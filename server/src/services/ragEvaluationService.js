import { randomUUID } from 'node:crypto';
import * as defaultAiService from './aiService.js';
import { NOT_FOUND_ANSWER, assessGrounding } from './groundingService.js';
import { tokenizeForRetrieval } from './questionNormalizer.js';
import { createDocumentHash } from './ragEvaluationDatasetService.js';
import { validateAnswerValues } from './answerValidationService.js';

const LIMITS = [1, 3, 5, 10];
const FAILURE_TYPES = ['PARSING_FAILURE', 'RETRIEVAL_FAILURE', 'RERANKING_FAILURE',
  'CONTEXT_FAILURE', 'ANSWER_FAILURE', 'GROUNDING_FAILURE', 'CITATION_FAILURE',
  'ABSTENTION_FAILURE', 'INVALID_EVALUATION_CASE'];
const average = (values) => values.length
  ? values.reduce((sum, value) => sum + value, 0) / values.length : 'N/A';
const keyOf = (value) => `${value?.documentId || ''}:${value?.chunkId || value || ''}`;
const expectedKeys = (item) => new Set(item.expectedEvidence.map(keyOf));
const rankOf = (chunks, expected) => {
  const rank = chunks.findIndex((chunk) => expected.has(keyOf(chunk)));
  return rank < 0 ? null : rank + 1;
};
const coverageOf = (chunks, expected) => {
  if (!expected.size) return 'N/A';
  return new Set(chunks.filter((chunk) => expected.has(keyOf(chunk))).map(keyOf)).size / expected.size;
};

function extractValues(text) {
  const patterns = [/(?:[$€£₹]\s*)?\d[\d,.]*(?:\s*%|\s*(?:USD|EUR|GBP|INR))?/giu,
    /\b(?:v(?:ersion)?\s*)?\d+(?:\.\d+){1,3}\b/giu, /\b[A-Z]{1,8}[-/]?\d[A-Z0-9-]*\b/g];
  return [...new Set(patterns.flatMap((pattern) => String(text || '').match(pattern) || [])
    .map((value) => value.toLowerCase().replace(/[\s,]/g, '')))];
}

export function evaluateExactValues(evidenceText, answer) {
  const expected = extractValues(evidenceText);
  const actual = new Set(extractValues(answer));
  const matched = expected.filter((value) => actual.has(value));
  return { applicable: expected.length > 0, expected, matched,
    accuracy: expected.length ? matched.length / expected.length : 'N/A' };
}

export function assessAbstention({ answer, sources = [], grounded = false }) {
  const text = String(answer || '').toLowerCase();
  const unavailable = ['not in the document', 'not in the uploaded', 'not provided',
    'not stated', 'not available', 'cannot find', "couldn't find", 'does not specify',
    'does not mention', 'insufficient information', 'unsupported']
    .some((phrase) => text.includes(phrase));
  const abstained = !grounded && (answer === NOT_FOUND_ANSWER || unavailable || !text.trim());
  return { abstained, avoidsUnsupportedFact: abstained,
    avoidsUnrelatedCitation: abstained && sources.length === 0,
    correct: abstained && sources.length === 0 };
}

function answerSupported(expectedAnswer, actualAnswer) {
  const expected = [...new Set(tokenizeForRetrieval(expectedAnswer))];
  const actual = new Set(tokenizeForRetrieval(actualAnswer));
  const termCoverage = expected.length
    ? expected.filter((term) => actual.has(term)).length / expected.length : 0;
  const values = evaluateExactValues(expectedAnswer, actualAnswer);
  return termCoverage >= 0.7 && (!values.applicable || values.accuracy === 1);
}

function normalizeCase(item, documents, index) {
  const chunks = documents.flatMap((document) => document.chunks);
  const byId = new Map(chunks.map((chunk) => [chunk.chunkId, chunk]));
  const ids = item.expectedChunkIds || item.supportingChunkIds || [];
  const evidence = item.evidence || item.expectedEvidence || ids.map((id) => {
    const chunk = byId.get(id);
    return chunk && { documentId: chunk.documentId, chunkId: chunk.chunkId,
      page: chunk.source?.page ?? null, section: chunk.section || chunk.heading || null,
      text: chunk.text };
  }).filter(Boolean);
  const shouldAnswer = item.expectedBehavior
    ? item.expectedBehavior === 'ANSWER' : Boolean(item.shouldAnswer);
  return { id: item.id || `case-${index + 1}`,
    type: String(item.type || item.category || (shouldAnswer ? 'DIRECT_FACTUAL' : 'UNSUPPORTED')).toUpperCase(),
    question: item.question, expectedBehavior: shouldAnswer ? 'ANSWER' : 'ABSTAIN',
    expectedAnswer: item.expectedAnswer || '', expectedEvidence: evidence,
    expectedDocumentIds: item.expectedDocumentIds || [...new Set(evidence.map((e) => e.documentId))],
    expectedChunkIds: ids.length ? ids : evidence.map((e) => e.chunkId),
    expectedPages: item.expectedPages || [...new Set(evidence.map((e) => e.page).filter(Number.isInteger))],
    expectedSections: item.expectedSections || [...new Set(evidence.map((e) => e.section).filter(Boolean))],
    shouldAnswer, supportingChunkIds: ids.length ? ids : evidence.map((e) => e.chunkId) };
}

export async function generateEvaluationDatasetCases(documents, {
  generateCases = defaultAiService.generateEvaluationCases, maxCasesPerDocument = 30,
  includeCrossDocumentCases = false,
} = {}) {
  const cases = [];
  for (const document of documents) {
    const generated = await generateCases(document.chunks, { maxCases: maxCasesPerDocument });
    cases.push(...generated.map((item, index) => normalizeCase(item, [document], index)));
  }
  if (includeCrossDocumentCases && documents.length > 1) {
    const generated = await generateCases(documents.flatMap((document) => document.chunks),
      { maxCases: Math.min(maxCasesPerDocument, 10), crossDocument: true });
    const crossDocument = generated.map((item, index) => normalizeCase(item, documents,
      cases.length + index)).filter((item) => item.expectedBehavior === 'ANSWER'
        && new Set(item.expectedEvidence.map((entry) => entry.documentId)).size > 1);
    cases.push(...crossDocument);
  }
  return cases;
}

function rankingMetrics(cases, field) {
  const positive = cases.filter((item) => item.expectedBehavior === 'ANSWER' && item.validEvaluationCase);
  const metrics = {};
  for (const limit of LIMITS) metrics[`recallAt${limit}`] = average(positive.map((item) => (
    item[field].slice(0, limit).some((chunk) => expectedKeys(item).has(keyOf(chunk))) ? 1 : 0)));
  metrics.mrr = average(positive.map((item) => {
    const rank = rankOf(item[field], expectedKeys(item)); return rank ? 1 / rank : 0;
  }));
  return metrics;
}

function citationCorrect(item, sources) {
  if (item.expectedBehavior === 'ABSTAIN') return sources.length === 0;
  return item.expectedEvidence.length > 0 && item.expectedEvidence.every((evidence) => (
    sources.some((source) => evidence.chunkId === source.chunkId
      && (!source.documentId || !evidence.documentId || evidence.documentId === source.documentId))
  ));
}

function classify(item, candidateCoverage, rerankedCoverage, contextCoverage,
  answerCorrect, grounded, citation, abstention, negativeGrounded = false) {
  if (item.expectedBehavior === 'ABSTAIN') {
    if (!abstention.correct && negativeGrounded) return 'INVALID_EVALUATION_CASE';
    return abstention.correct ? null : 'ABSTENTION_FAILURE';
  }
  if (!item.expectedEvidence.length || !item.expectedAnswer) return 'INVALID_EVALUATION_CASE';
  if (!candidateCoverage) return 'RETRIEVAL_FAILURE';
  if (!rerankedCoverage) return 'RERANKING_FAILURE';
  if (!contextCoverage) return 'CONTEXT_FAILURE';
  if (!answerCorrect) return 'ANSWER_FAILURE';
  if (!grounded) return 'GROUNDING_FAILURE';
  if (!citation) return 'CITATION_FAILURE';
  return null;
}

export function createRagEvaluationService({ generateCases = defaultAiService.generateEvaluationCases,
  assessGroundedAnswer = assessGrounding } = {}) {
  return { async evaluateDocument({ document, documents = [document], retrieve, answer,
    maxCases = 30, dataset = null }) {
    if (!documents.every((item) => item?.documentId && Array.isArray(item.chunks)))
      throw new TypeError('Processed documents with chunks are required');
    if (typeof retrieve !== 'function' || typeof answer !== 'function')
      throw new TypeError('Production retrieve and answer functions are required');
    const raw = dataset?.cases || await generateEvaluationDatasetCases(documents,
      { generateCases, maxCasesPerDocument: maxCases });
    const cases = raw.map((item, index) => normalizeCase(item, documents, index));
    const evaluated = [];
    for (const item of cases) {
      const output = await retrieve({ question: item.question,
        documentIds: item.expectedDocumentIds.length ? item.expectedDocumentIds
          : documents.map((entry) => entry.documentId) });
      const candidates = Array.isArray(output) ? output
        : output.candidates || output.reranked || output.context || [];
      const reranked = Array.isArray(output) ? output : output.reranked || output.context || candidates;
      const context = Array.isArray(output) ? output : output.context || reranked;
      const response = await answer({ question: item.question,
        documentIds: item.expectedDocumentIds, retrievedChunks: context });
      const expected = expectedKeys(item);
      const candidateCoverage = coverageOf(candidates, expected);
      const rerankedCoverage = coverageOf(reranked, expected);
      const contextCoverage = coverageOf(context, expected);
      const baselineRank = rankOf(candidates, expected);
      const rerankedRank = rankOf(reranked, expected);
      const rankImprovement = !baselineRank && !rerankedRank ? 'notRetrieved'
        : !baselineRank ? 'improved' : !rerankedRank ? 'worsened'
          : rerankedRank < baselineRank ? 'improved'
            : rerankedRank > baselineRank ? 'worsened' : 'unchanged';
      const ground = response.answer && context.length
        ? assessGroundedAnswer(response.answer, context) : { grounded: false, coverage: 0 };
      const grounded = Boolean(response.grounded && ground.grounded);
      const abstention = assessAbstention(response);
      const answerCorrect = item.expectedBehavior === 'ANSWER'
        ? answerSupported(item.expectedAnswer, response.answer || '') : abstention.correct;
      const valueValidation = validateAnswerValues(response.answer, context);
      const sources = response.sources || [];
      const citation = citationCorrect(item, sources);
      const negativeGrounded = item.expectedBehavior === 'ABSTAIN'
        && Boolean(response.answer && context.length && ground.grounded);
      const validatedAnswerCorrect = answerCorrect && valueValidation.valid;
      const failureType = classify(item, candidateCoverage, rerankedCoverage, contextCoverage,
        validatedAnswerCorrect, grounded, citation, abstention, negativeGrounded);
      const irrelevant = context.filter((chunk) => !expected.has(keyOf(chunk))).length;
      evaluated.push({ ...item, validEvaluationCase: failureType !== 'INVALID_EVALUATION_CASE',
        requiredEvidenceCount: expected.size, retrievedEvidenceCount: expected.size
          ? Math.round(contextCoverage * expected.size) : 0, evidenceCoverage: contextCoverage,
        baseline: { retrieved: candidates, rank: baselineRank },
        reranked: { retrieved: reranked, rank: rerankedRank, answer: response.answer, sources },
        candidateChunkIds: candidates, rerankedChunkIds: reranked, contextChunkIds: context,
        retrievedChunkIds: context.map((chunk) => chunk.chunkId), rankImprovement,
        contextTokenCount: context.reduce((sum, chunk) => sum
          + (chunk.approximateTokens || Math.ceil(String(chunk.text || '').length / 4)), 0),
        irrelevantChunkCount: irrelevant, answer: response.answer, answerCorrect: validatedAnswerCorrect,
        completeness: validatedAnswerCorrect ? 1 : 0, grounded, groundingCoverage: ground.coverage,
        sourceCorrect: citation, exactValues: evaluateExactValues(
          item.expectedAnswer, response.answer),
        abstained: abstention.abstained, abstention, failureType,
        failureTypes: failureType ? [failureType] : [],
        failureCategories: failureType ? [failureType.toLowerCase()] : [],
        result: { retrieval: item.expectedBehavior === 'ABSTAIN' || candidateCoverage > 0 ? 'PASS' : 'FAIL',
          reranking: item.expectedBehavior === 'ABSTAIN' || rerankedCoverage > 0 ? 'PASS' : 'FAIL',
          context: item.expectedBehavior === 'ABSTAIN' || contextCoverage > 0 ? 'PASS' : 'FAIL',
          answer: validatedAnswerCorrect ? 'PASS' : 'FAIL',
          grounding: item.expectedBehavior === 'ABSTAIN' || grounded ? 'PASS' : 'FAIL',
          citation: citation ? 'PASS' : 'FAIL',
          abstention: item.expectedBehavior === 'ABSTAIN' ? (abstention.correct ? 'PASS' : 'FAIL') : 'N/A' } });
    }
    const valid = evaluated.filter((item) => item.validEvaluationCase);
    const positive = valid.filter((item) => item.expectedBehavior === 'ANSWER');
    const negative = valid.filter((item) => item.expectedBehavior === 'ABSTAIN');
    const retrieval = rankingMetrics(evaluated, 'candidateChunkIds');
    const reranking = rankingMetrics(evaluated, 'rerankedChunkIds');
    for (const state of ['improved', 'unchanged', 'worsened', 'notRetrieved'])
      reranking[state] = positive.filter((item) => item.rankImprovement === state).length;
    const failures = Object.fromEntries(FAILURE_TYPES.map((type) => [
      type.replace('_FAILURE', '').toLowerCase(), evaluated.filter((item) => item.failureType === type).length]));
    const answerAccuracy = average(positive.map((item) => Number(item.answerCorrect)));
    const groundedRate = average(positive.map((item) => Number(item.grounded)));
    const sourceAccuracy = average(valid.map((item) => Number(item.sourceCorrect)));
    const abstentionAccuracy = average(negative.map((item) => Number(item.abstention.correct)));
    const falseAnswerRate = average(negative.map((item) => Number(!item.abstention.correct)));
    return { schemaVersion: 2, evaluationId: dataset?.evaluationId || randomUUID(),
      generatedAt: new Date().toISOString(),
      document: documents.length === 1 ? documents[0].filename : 'multiple documents',
      documentId: documents.length === 1 ? documents[0].documentId : null,
      documentName: documents.length === 1 ? documents[0].filename : null,
      documentHash: documents.length === 1 ? createDocumentHash(documents[0]) : null,
      documents: documents.map((entry) => ({ documentId: entry.documentId,
        documentName: entry.filename, documentHash: createDocumentHash(entry) })),
      totalCases: evaluated.length, evaluationCases: evaluated.length,
      validEvaluationCases: valid.length, retrieval, reranking,
      context: { evidenceCoverage: average(positive.map((item) => item.evidenceCoverage)),
        irrelevantChunkRate: average(positive.map((item) => item.contextChunkIds.length
          ? item.irrelevantChunkCount / item.contextChunkIds.length : 0)),
        contextInclusion: average(positive.map((item) => Number(item.evidenceCoverage > 0))),
        omittedEvidenceRate: average(positive.map((item) => 1 - item.evidenceCoverage)) },
      answer: { correctness: answerAccuracy,
        completeness: average(positive.map((item) => item.completeness)), groundedness: groundedRate },
      citation: { accuracy: sourceAccuracy, completeness: sourceAccuracy },
      abstention: { accuracy: abstentionAccuracy, falseAnswerRate },
      failures, cases: evaluated, answerAccuracy, groundedAnswerRate: groundedRate,
      abstentionAccuracy, falseAnswerRate, sourceAccuracy, citationAccuracy: sourceAccuracy,
      unsupportedAnswerRate: falseAnswerRate,
      methodology: { scope: 'Metrics apply only to this evaluation dataset and document versions.',
        deterministic: 'Ranking, coverage, exact values, citations, and abstention use deterministic checks.',
        heuristic: 'Answer semantic correctness and groundedness are heuristic.' } };
  } };
}

const METRICS = ['retrieval.recallAt1', 'retrieval.recallAt3', 'retrieval.recallAt5',
  'retrieval.recallAt10', 'retrieval.mrr', 'reranking.recallAt1', 'reranking.recallAt3',
  'reranking.recallAt5', 'reranking.recallAt10', 'reranking.mrr', 'answer.correctness',
  'answer.completeness', 'answer.groundedness', 'context.evidenceCoverage',
  'context.contextInclusion', 'context.omittedEvidenceRate', 'citation.accuracy',
  'citation.completeness', 'abstention.accuracy', 'abstention.falseAnswerRate',
  'failures.retrieval', 'failures.reranking', 'failures.context', 'failures.answer',
  'failures.grounding', 'failures.citation', 'failures.abstention',
  'failures.invalid_evaluation_case'];
const getPath = (value, path) => path.split('.').reduce((current, part) => current?.[part], value);
function metricValue(report, name) {
  const current = getPath(report, name);
  if (current !== undefined) return current;
  const legacy = {
    'answer.correctness': 'answerAccuracy',
    'answer.groundedness': 'groundedAnswerRate',
    'citation.accuracy': 'sourceAccuracy',
    'abstention.accuracy': 'abstentionAccuracy',
    'abstention.falseAnswerRate': 'falseAnswerRate',
  };
  return legacy[name] ? report[legacy[name]] : undefined;
}
export function compareEvaluationReports(previousReport, currentReport, { maxRecallDrop = 0.05 } = {}) {
  const metrics = Object.fromEntries(METRICS.map((name) => {
    const previous = metricValue(previousReport, name); const current = metricValue(currentReport, name);
    const comparable = Number.isFinite(previous) && Number.isFinite(current);
    const delta = comparable ? current - previous : 'N/A';
    const tolerance = name.includes('recallAt') ? maxRecallDrop : 0;
    const lowerIsBetter = name.endsWith('falseAnswerRate')
      || name.endsWith('omittedEvidenceRate') || name.startsWith('failures.');
    const regression = comparable && (lowerIsBetter
      ? delta > tolerance : delta < -tolerance);
    return [name, { previous, current, delta, regression }];
  }));
  const regressions = Object.entries(metrics).filter(([, value]) => value.regression).map(([name]) => name);
  return { comparableDocuments: JSON.stringify(previousReport.documents || previousReport.documentHash)
      === JSON.stringify(currentReport.documents || currentReport.documentHash), maxRecallDrop,
    status: regressions.length ? 'REGRESSION DETECTED' : 'NO CONFIGURED REGRESSION',
    metrics, regressions, disclaimer: 'Results apply only to the evaluated dataset and document versions.' };
}

const service = createRagEvaluationService();
export const evaluateDocument = service.evaluateDocument;
