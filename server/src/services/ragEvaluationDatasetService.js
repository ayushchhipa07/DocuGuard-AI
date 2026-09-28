import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DATASET_VERSION = 1;
export const GENERATOR_VERSION = 'rag-eval-generator-v2';
export const EVALUATOR_VERSION = 'rag-evaluator-v2';
export const DEFAULT_EVALUATION_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)), '../../evaluation',
);

export const EVALUATION_ERROR_CODES = Object.freeze({
  DATASET_NOT_FOUND: 'DATASET_NOT_FOUND',
  DATASET_CORRUPTED: 'DATASET_CORRUPTED',
  DATASET_VERSION_INCOMPATIBLE: 'DATASET_VERSION_INCOMPATIBLE',
  DATASET_DOCUMENT_MISMATCH: 'DATASET_DOCUMENT_MISMATCH',
  DATASET_MISSING_CHUNK: 'DATASET_MISSING_CHUNK',
  DATASET_ALREADY_EXISTS: 'DATASET_ALREADY_EXISTS',
  REPORT_NOT_FOUND: 'REPORT_NOT_FOUND',
  REPORT_ALREADY_EXISTS: 'REPORT_ALREADY_EXISTS',
});

export class EvaluationPersistenceError extends Error {
  constructor(code, message, options = {}) {
    super(message, options); this.name = 'EvaluationPersistenceError'; this.code = code;
  }
}

export function createDocumentHash(document) {
  if (!document?.documentId || !Array.isArray(document.chunks))
    throw new TypeError('A processed document with chunks is required');
  return createHash('sha256').update(document.chunks.map((chunk) => [
    chunk.chunkId, chunk.text, chunk.source?.page ?? '', chunk.heading ?? '',
    chunk.section ?? '', chunk.subsection ?? '', chunk.blockType ?? '',
  ].join('\u0000')).join('\u0001')).digest('hex');
}

function evidenceFromCase(item) {
  return (item.expectedEvidence || item.evidence || []).map((entry) => ({
    documentId: entry.documentId,
    chunkId: entry.chunkId,
    page: entry.page ?? null,
    section: entry.section || null,
    evidenceText: entry.evidenceText || entry.text || '',
  }));
}

export function validateEvaluationCases(cases, documents) {
  const chunks = documents.flatMap((document) => document.chunks);
  const chunksById = new Map(chunks.map((chunk) => [chunk.chunkId, chunk]));
  const documentIds = new Set(documents.map((document) => document.documentId));
  const validCases = [];
  const invalidCases = [];

  for (const [index, item] of (cases || []).entries()) {
    const expectedBehavior = item.expectedBehavior || (item.shouldAnswer ? 'ANSWER' : 'ABSTAIN');
    const expectedEvidence = evidenceFromCase(item);
    let reason = null;
    if (typeof item.question !== 'string' || !item.question.trim()) reason = 'Question is empty';
    else if (!['ANSWER', 'ABSTAIN'].includes(expectedBehavior)) reason = 'Expected behavior is invalid';
    else if (expectedBehavior === 'ANSWER' && expectedEvidence.length === 0)
      reason = 'Answerable case has no expected evidence';
    else if (expectedBehavior === 'ABSTAIN' && expectedEvidence.length > 0)
      reason = 'Abstention case contains expected evidence';
    else if (expectedBehavior === 'ABSTAIN' && item.expectedAnswer)
      reason = 'Abstention case contains an expected answer';
    else {
      for (const evidence of expectedEvidence) {
        const chunk = chunksById.get(evidence.chunkId);
        if (!chunk || !documentIds.has(evidence.documentId)) {
          reason = 'Expected evidence references a missing chunk or document'; break;
        }
        if (chunk.documentId !== evidence.documentId) {
          reason = 'Expected evidence document identity does not match'; break;
        }
        if (!evidence.evidenceText || !chunk.text.includes(evidence.evidenceText)) {
          reason = 'Expected evidence text is not present in its chunk'; break;
        }
      }
    }
    const normalized = {
      caseId: item.caseId || item.id || `case-${index + 1}`,
      type: item.type || item.category || (expectedBehavior === 'ANSWER' ? 'FACTUAL' : 'UNSUPPORTED'),
      question: item.question?.trim(), expectedBehavior, expectedEvidence,
      ...(expectedBehavior === 'ANSWER' && item.expectedAnswer
        ? { expectedAnswer: item.expectedAnswer } : {}),
    };
    if (reason) invalidCases.push({ ...normalized, failureType: 'INVALID_EVALUATION_CASE', reason });
    else validCases.push(normalized);
  }
  return { validCases, invalidCases };
}

export function createEvaluationDataset({ documents, cases,
  generatorVersion = GENERATOR_VERSION }) {
  if (!Array.isArray(documents) || documents.length === 0 || !Array.isArray(cases))
    throw new TypeError('Documents and evaluation cases are required');
  const { validCases, invalidCases } = validateEvaluationCases(cases, documents);
  if (!validCases.length) throw new EvaluationPersistenceError(
    EVALUATION_ERROR_CODES.DATASET_CORRUPTED, 'No valid evaluation cases were generated');
  const evaluationDatasetId = randomUUID();
  const snapshots = documents.map((document) => ({
    documentId: document.documentId, documentName: document.filename,
    documentHash: createDocumentHash(document), documentVersion: document.documentId,
    format: document.format || null, mimeType: document.mimeType || null,
    chunks: structuredClone(document.chunks),
  }));
  const primary = snapshots[0];
  return {
    datasetVersion: DATASET_VERSION, schemaVersion: DATASET_VERSION,
    evaluationDatasetId, evaluationId: evaluationDatasetId,
    documentId: documents.length === 1 ? primary.documentId : null,
    documentName: documents.length === 1 ? primary.documentName : 'multiple documents',
    documentHash: documents.length === 1 ? primary.documentHash : null,
    documentVersion: documents.length === 1 ? primary.documentVersion : null,
    createdAt: new Date().toISOString(), generatedAt: new Date().toISOString(),
    generatorVersion, documents: snapshots.map(({ chunks: _chunks, ...metadata }) => metadata),
    documentSnapshots: snapshots, cases: validCases,
    generationSummary: { requestedCases: cases.length, activeCases: validCases.length,
      invalidCases: invalidCases.length, rejected: invalidCases },
  };
}

function validateDatasetShape(dataset) {
  if (!dataset || dataset.datasetVersion !== DATASET_VERSION)
    throw new EvaluationPersistenceError(EVALUATION_ERROR_CODES.DATASET_VERSION_INCOMPATIBLE,
      `Dataset version must be ${DATASET_VERSION}`);
  if (!dataset.evaluationDatasetId || !Array.isArray(dataset.cases)
    || !Array.isArray(dataset.documentSnapshots))
    throw new EvaluationPersistenceError(EVALUATION_ERROR_CODES.DATASET_CORRUPTED,
      'Evaluation dataset is missing required fields');
  const validation = validateEvaluationCases(dataset.cases, dataset.documentSnapshots.map((snapshot) => ({
    documentId: snapshot.documentId, filename: snapshot.documentName, chunks: snapshot.chunks,
  })));
  if (validation.invalidCases.length)
    throw new EvaluationPersistenceError(EVALUATION_ERROR_CODES.DATASET_MISSING_CHUNK,
      validation.invalidCases[0].reason);
  return dataset;
}

export function validateDatasetDocuments(dataset, documents) {
  const current = new Map(documents.map((document) => [document.documentId, createDocumentHash(document)]));
  const staleDocuments = dataset.documents.filter((document) =>
    current.get(document.documentId) !== document.documentHash).map((document) => document.documentId);
  return { valid: staleDocuments.length === 0, staleDocuments,
    code: staleDocuments.length ? EVALUATION_ERROR_CODES.DATASET_DOCUMENT_MISMATCH : null };
}

export function datasetPathFor(root, datasetId) {
  return path.join(root, 'datasets', `${datasetId}.json`);
}
export function reportPathFor(root, datasetId, reportName) {
  return path.join(root, 'reports', datasetId, `${reportName}.json`);
}

async function writeImmutable(filePath, value, code) {
  await mkdir(path.dirname(filePath), { recursive: true });
  try { await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' }); }
  catch (error) {
    if (error?.code === 'EEXIST') throw new EvaluationPersistenceError(code,
      `Refusing to overwrite immutable evaluation artifact: ${filePath}`);
    throw error;
  }
  return path.resolve(filePath);
}

export async function saveEvaluationDataset(filePathOrRoot, dataset, { useDatasetId = false } = {}) {
  validateDatasetShape(dataset);
  const filePath = useDatasetId
    ? datasetPathFor(filePathOrRoot, dataset.evaluationDatasetId) : filePathOrRoot;
  return writeImmutable(filePath, dataset, EVALUATION_ERROR_CODES.DATASET_ALREADY_EXISTS);
}

export async function loadEvaluationDataset(filePathOrId,
  { root = DEFAULT_EVALUATION_ROOT } = {}) {
  const filePath = path.extname(filePathOrId) === '.json'
    ? path.resolve(filePathOrId) : datasetPathFor(root, filePathOrId);
  let text;
  try { text = await readFile(filePath, 'utf8'); }
  catch (error) {
    if (error?.code === 'ENOENT') throw new EvaluationPersistenceError(
      EVALUATION_ERROR_CODES.DATASET_NOT_FOUND, `Evaluation dataset was not found: ${filePathOrId}`);
    throw error;
  }
  try { return validateDatasetShape(JSON.parse(text)); }
  catch (error) {
    if (error instanceof EvaluationPersistenceError) throw error;
    throw new EvaluationPersistenceError(EVALUATION_ERROR_CODES.DATASET_CORRUPTED,
      `Evaluation dataset JSON is corrupted: ${filePath}`, { cause: error });
  }
}

export async function listEvaluationDatasets(root = DEFAULT_EVALUATION_ROOT) {
  const directory = path.join(root, 'datasets');
  try { await access(directory); } catch { return []; }
  const files = (await readdir(directory)).filter((file) => file.endsWith('.json')).sort();
  const datasets = [];
  for (const file of files) {
    try {
      const dataset = await loadEvaluationDataset(path.join(directory, file), { root });
      datasets.push({ evaluationDatasetId: dataset.evaluationDatasetId,
        documentName: dataset.documentName, documentHash: dataset.documentHash,
        caseCount: dataset.cases.length, createdAt: dataset.createdAt,
        datasetVersion: dataset.datasetVersion, generatorVersion: dataset.generatorVersion });
    } catch { /* Corrupted files are excluded from normal listing. */ }
  }
  return datasets;
}

export async function saveEvaluationReport(root, dataset, reportName, report) {
  const value = { ...report, evaluationDatasetId: dataset.evaluationDatasetId,
    datasetVersion: dataset.datasetVersion, generatorVersion: dataset.generatorVersion,
    evaluatorVersion: EVALUATOR_VERSION, documentHash: dataset.documentHash,
    evaluatedAt: new Date().toISOString() };
  return writeImmutable(reportPathFor(root, dataset.evaluationDatasetId, reportName), value,
    EVALUATION_ERROR_CODES.REPORT_ALREADY_EXISTS);
}

export async function loadEvaluationReport(root, datasetId, reportName) {
  const filePath = reportPathFor(root, datasetId, reportName);
  try { return JSON.parse(await readFile(filePath, 'utf8')); }
  catch (error) {
    if (error?.code === 'ENOENT') throw new EvaluationPersistenceError(
      EVALUATION_ERROR_CODES.REPORT_NOT_FOUND, `Evaluation report was not found: ${reportName}`);
    throw error;
  }
}

export function compareCaseReports(baseline, current) {
  const currentById = new Map(current.cases.map((item) => [item.caseId || item.id, item]));
  return baseline.cases.map((before) => {
    const caseId = before.caseId || before.id;
    const after = currentById.get(caseId);
    if (!after) return { caseId, failureType: 'INVALID_EVALUATION_CASE', reason: 'Case missing from current report' };
    const beforeRank = before.reranked?.rank ?? before.baseline?.rank ?? null;
    const afterRank = after.reranked?.rank ?? after.baseline?.rank ?? null;
    return { caseId, question: before.question,
      baseline: { rank: beforeRank, context: before.contextChunkIds,
        answer: before.answer, sources: before.reranked?.sources || [],
        grounded: before.grounded, failureType: before.failureType },
      current: { rank: afterRank, context: after.contextChunkIds,
        answer: after.answer, sources: after.reranked?.sources || [],
        grounded: after.grounded, failureType: after.failureType },
      change: { rankImproved: beforeRank !== null && afterRank !== null && afterRank < beforeRank,
        answerImproved: !before.answerCorrect && Boolean(after.answerCorrect),
        failureChanged: before.failureType !== after.failureType } };
  });
}
