import * as defaultAiService from './aiService.js';
import { NOT_FOUND_ANSWER, assessGrounding } from './groundingService.js';
import { tokenizeForRetrieval } from './questionNormalizer.js';

function average(values) {
  return values.length
    ? values.reduce((sum, value) => sum + value, 0) / values.length
    : 'N/A';
}

const REPORT_METRICS = [
  ['retrieval.recallAt1', (report) => report.retrieval?.recallAt1],
  ['retrieval.recallAt3', (report) => report.retrieval?.recallAt3],
  ['retrieval.recallAt5', (report) => report.retrieval?.recallAt5],
  ['retrieval.mrr', (report) => report.retrieval?.mrr],
  ['answerAccuracy', (report) => report.answerAccuracy],
  ['groundedAnswerRate', (report) => report.groundedAnswerRate],
  ['abstentionAccuracy', (report) => report.abstentionAccuracy],
  ['falseAnswerRate', (report) => report.falseAnswerRate],
  ['sourceAccuracy', (report) => report.sourceAccuracy],
];

export function compareEvaluationReports(previousReport, currentReport) {
  if (!previousReport || !currentReport) {
    throw new TypeError('Previous and current evaluation reports are required');
  }

  const metrics = Object.fromEntries(REPORT_METRICS.map(([name, getValue]) => {
    const previous = getValue(previousReport);
    const current = getValue(currentReport);
    const comparable = Number.isFinite(previous) && Number.isFinite(current);
    const delta = comparable ? current - previous : 'N/A';
    const lowerIsBetter = name === 'falseAnswerRate';
    const regression = comparable && (lowerIsBetter ? delta > 0 : delta < 0);

    return [name, { previous, current, delta, regression }];
  }));

  return {
    previousDocument: previousReport.document,
    currentDocument: currentReport.document,
    comparableDocuments: previousReport.document === currentReport.document,
    metrics,
    regressions: Object.entries(metrics)
      .filter(([, value]) => value.regression)
      .map(([name]) => name),
  };
}

function expectedAnswerSupported(expectedAnswer, actualAnswer) {
  const expectedTerms = tokenizeForRetrieval(expectedAnswer);
  const actualTerms = new Set(tokenizeForRetrieval(actualAnswer));
  const expectedNumbers = expectedAnswer.match(/\b\d+(?:\.\d+)?%?\b/g) || [];
  const actualNumbers = new Set(actualAnswer.match(/\b\d+(?:\.\d+)?%?\b/g) || []);
  const coverage = expectedTerms.length
    ? expectedTerms.filter((term) => actualTerms.has(term)).length / expectedTerms.length
    : 0;

  return coverage >= 0.7
    && expectedNumbers.every((number) => actualNumbers.has(number));
}

function retrievalMetrics(cases) {
  const positiveCases = cases.filter((item) => item.shouldAnswer);
  const recallAt = (limit) => average(positiveCases.map((item) => {
    const expected = new Set(item.supportingChunkIds);
    return item.retrievedChunkIds.slice(0, limit).some((id) => expected.has(id))
      ? 1
      : 0;
  }));
  const reciprocalRanks = positiveCases.map((item) => {
    const expected = new Set(item.supportingChunkIds);
    const rank = item.retrievedChunkIds.findIndex((id) => expected.has(id));
    return rank < 0 ? 0 : 1 / (rank + 1);
  });

  return {
    recallAt1: recallAt(1),
    recallAt3: recallAt(3),
    recallAt5: recallAt(5),
    mrr: average(reciprocalRanks),
  };
}

export function createRagEvaluationService({
  generateCases = defaultAiService.generateEvaluationCases,
  assessGroundedAnswer = assessGrounding,
} = {}) {
  return {
    async evaluateDocument({
      document,
      retrieve,
      answer,
      maxCases = 20,
    }) {
      if (!document?.documentId || !Array.isArray(document.chunks)) {
        throw new TypeError('A processed document with chunks is required');
      }
      if (typeof retrieve !== 'function' || typeof answer !== 'function') {
        throw new TypeError('Production retrieve and answer functions are required');
      }

      const generatedCases = await generateCases(document.chunks, { maxCases });
      const evaluatedCases = [];

      for (const generatedCase of generatedCases) {
        const retrievedChunks = await retrieve({
          question: generatedCase.question,
          documentIds: [document.documentId],
        });
        const result = await answer({
          question: generatedCase.question,
          documentIds: [document.documentId],
          retrievedChunks,
        });
        const groundedAssessment = result.answer && retrievedChunks.length
          ? assessGroundedAnswer(result.answer, retrievedChunks)
          : { grounded: false, coverage: 0 };
        const abstained = !result.grounded || result.answer === NOT_FOUND_ANSWER;
        const invalidNegativeCase = !generatedCase.shouldAnswer
          && !abstained
          && groundedAssessment.grounded;
        const answerCorrect = generatedCase.shouldAnswer
          ? expectedAnswerSupported(generatedCase.expectedAnswer, result.answer || '')
          : invalidNegativeCase ? null : abstained;
        const sourceIds = new Set((result.sources || []).map((source) => source.chunkId));
        const sourceCorrect = generatedCase.shouldAnswer
          ? generatedCase.supportingChunkIds.some((id) => sourceIds.has(id))
          : invalidNegativeCase ? null : (result.sources || []).length === 0;

        evaluatedCases.push({
          ...generatedCase,
          retrievedChunkIds: retrievedChunks.map((chunk) => chunk.chunkId),
          retrievedScores: retrievedChunks.map((chunk) => chunk.score ?? null),
          answer: result.answer,
          grounded: Boolean(result.grounded && groundedAssessment.grounded),
          groundingCoverage: groundedAssessment.coverage,
          answerCorrect,
          sourceCorrect,
          abstained,
          validEvaluationCase: !invalidNegativeCase,
          failureCategories: [
            invalidNegativeCase && 'invalid_negative_case',
            answerCorrect === false && 'answer_failure',
            result.grounded && !groundedAssessment.grounded && 'grounding_failure',
            sourceCorrect === false && 'source_failure',
            !generatedCase.shouldAnswer
              && !invalidNegativeCase
              && !abstained
              && 'false_answer',
          ].filter(Boolean),
        });
      }

      const positiveCases = evaluatedCases.filter((item) => item.shouldAnswer);
      const negativeCases = evaluatedCases.filter(
        (item) => !item.shouldAnswer && item.validEvaluationCase,
      );
      const validCases = evaluatedCases.filter((item) => item.validEvaluationCase);

      return {
        document: document.filename,
        evaluationCases: evaluatedCases.length,
        validEvaluationCases: validCases.length,
        retrieval: retrievalMetrics(evaluatedCases),
        answerAccuracy: average(positiveCases.map((item) => Number(item.answerCorrect))),
        groundedAnswerRate: average(positiveCases.map((item) => Number(item.grounded))),
        abstentionAccuracy: average(negativeCases.map((item) => Number(item.abstained))),
        falseAnswerRate: average(negativeCases.map((item) => Number(!item.abstained))),
        sourceAccuracy: average(validCases.map((item) => Number(item.sourceCorrect))),
        failures: evaluatedCases.filter((item) => item.failureCategories.length > 0),
        cases: evaluatedCases,
        methodology: {
          answerAccuracy: 'Normalized term coverage (>= 0.70) with exact numeric preservation.',
          groundedness: 'Existing deterministic answer-to-context coverage and entity/number checks.',
          limitation: 'These heuristics are transparent but do not prove semantic equivalence or perfect groundedness.',
        },
      };
    },
  };
}

const ragEvaluationService = createRagEvaluationService();
export const evaluateDocument = ragEvaluationService.evaluateDocument;
