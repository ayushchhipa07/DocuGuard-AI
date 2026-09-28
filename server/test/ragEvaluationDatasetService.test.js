import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  EVALUATION_ERROR_CODES, EvaluationPersistenceError, compareCaseReports,
  createDocumentHash, createEvaluationDataset, listEvaluationDatasets,
  loadEvaluationDataset, loadEvaluationReport, saveEvaluationDataset,
  saveEvaluationReport, validateDatasetDocuments, validateEvaluationCases,
} from '../src/services/ragEvaluationDatasetService.js';

const document = { documentId: 'doc-1', filename: 'arbitrary.pdf', format: 'pdf', chunks: [
  { documentId: 'doc-1', chunkId: 'chunk-1', chunkIndex: 0,
    text: 'Version 3.2 was released.', section: 'Release', source: { page: 2 } },
] };
const generatedCase = { id: 'case-1', type: 'EXACT_VALUE', question: 'Which version?',
  expectedBehavior: 'ANSWER', expectedAnswer: 'Version 3.2', expectedEvidence: [{
    documentId: 'doc-1', chunkId: 'chunk-1', page: 2, section: 'Release',
    text: 'Version 3.2 was released.',
  }] };

test('creates stable hashes and reports document-version mismatch', () => {
  assert.equal(createDocumentHash(document), createDocumentHash(structuredClone(document)));
  const dataset = createEvaluationDataset({ documents: [document], cases: [generatedCase] });
  assert.deepEqual(validateDatasetDocuments(dataset, [document]),
    { valid: true, staleDocuments: [], code: null });
  const changed = structuredClone(document); changed.chunks[0].text = 'Version 3.3 was released.';
  const result = validateDatasetDocuments(dataset, [changed]);
  assert.equal(result.valid, false);
  assert.equal(result.code, EVALUATION_ERROR_CODES.DATASET_DOCUMENT_MISMATCH);
});

test('rejects invalid answer, abstention, document, and missing-chunk cases', () => {
  const validation = validateEvaluationCases([
    { question: '', expectedBehavior: 'ANSWER', expectedEvidence: [] },
    { question: 'Unsupported?', expectedBehavior: 'ABSTAIN', expectedAnswer: 'Invented',
      expectedEvidence: [] },
    { question: 'Missing?', expectedBehavior: 'ANSWER', expectedEvidence: [{
      documentId: 'doc-1', chunkId: 'missing', evidenceText: 'Missing' }] },
    generatedCase,
  ], [document]);
  assert.equal(validation.validCases.length, 1);
  assert.equal(validation.invalidCases.length, 3);
  assert.ok(validation.invalidCases.every((item) => item.failureType === 'INVALID_EVALUATION_CASE'));
});

test('persists immutable datasets, lists them, and loads identical cases twice', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'docuguard-eval-'));
  try {
    const dataset = createEvaluationDataset({ documents: [document], cases: [generatedCase] });
    await saveEvaluationDataset(root, dataset, { useDatasetId: true });
    const first = await loadEvaluationDataset(dataset.evaluationDatasetId, { root });
    const second = await loadEvaluationDataset(dataset.evaluationDatasetId, { root });
    assert.deepEqual(first.cases, second.cases);
    assert.equal(first.documentHash, second.documentHash);
    assert.equal(first.evaluationDatasetId, second.evaluationDatasetId);
    const listed = await listEvaluationDatasets(root);
    assert.equal(listed[0].evaluationDatasetId, dataset.evaluationDatasetId);
    await assert.rejects(() => saveEvaluationDataset(root, dataset, { useDatasetId: true }),
      (error) => error.code === EVALUATION_ERROR_CODES.DATASET_ALREADY_EXISTS);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('returns controlled errors for missing, corrupted, incompatible, and missing-chunk datasets', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'docuguard-eval-invalid-'));
  const directory = path.join(root, 'datasets'); await mkdir(directory, { recursive: true });
  try {
    await assert.rejects(() => loadEvaluationDataset('missing', { root }),
      (error) => error.code === EVALUATION_ERROR_CODES.DATASET_NOT_FOUND);
    await writeFile(path.join(directory, 'corrupt.json'), '{bad', 'utf8');
    await assert.rejects(() => loadEvaluationDataset('corrupt', { root }),
      (error) => error.code === EVALUATION_ERROR_CODES.DATASET_CORRUPTED);
    await writeFile(path.join(directory, 'version.json'), JSON.stringify({ datasetVersion: 999 }), 'utf8');
    await assert.rejects(() => loadEvaluationDataset('version', { root }),
      (error) => error.code === EVALUATION_ERROR_CODES.DATASET_VERSION_INCOMPATIBLE);
    const dataset = createEvaluationDataset({ documents: [document], cases: [generatedCase] });
    dataset.documentSnapshots[0].chunks = [];
    await writeFile(path.join(directory, 'chunk.json'), JSON.stringify(dataset), 'utf8');
    await assert.rejects(() => loadEvaluationDataset('chunk', { root }),
      (error) => error.code === EVALUATION_ERROR_CODES.DATASET_MISSING_CHUNK);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('persists versioned reports and produces case-level comparisons', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'docuguard-reports-'));
  try {
    const dataset = createEvaluationDataset({ documents: [document], cases: [generatedCase] });
    const baseline = { cases: [{ caseId: 'case-1', question: 'Which version?',
      reranked: { rank: 3, sources: [] }, contextChunkIds: [], answer: 'Unknown',
      answerCorrect: false, grounded: false, failureType: 'ANSWER_FAILURE' }] };
    const current = { cases: [{ caseId: 'case-1', question: 'Which version?',
      reranked: { rank: 1, sources: [{ chunkId: 'chunk-1' }] }, contextChunkIds: ['chunk-1'],
      answer: 'Version 3.2', answerCorrect: true, grounded: true, failureType: null }] };
    await saveEvaluationReport(root, dataset, 'baseline', baseline);
    await saveEvaluationReport(root, dataset, 'current', current);
    const loaded = await loadEvaluationReport(root, dataset.evaluationDatasetId, 'baseline');
    assert.equal(loaded.evaluationDatasetId, dataset.evaluationDatasetId);
    const comparison = compareCaseReports(loaded,
      await loadEvaluationReport(root, dataset.evaluationDatasetId, 'current'));
    assert.deepEqual(comparison[0].change,
      { rankImproved: true, answerImproved: true, failureChanged: true });
    await assert.rejects(() => saveEvaluationReport(root, dataset, 'baseline', baseline),
      (error) => error.code === EVALUATION_ERROR_CODES.REPORT_ALREADY_EXISTS);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('critical reproducibility: baseline and current retain the same dataset identity and cases', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'docuguard-repro-'));
  try {
    const dataset = createEvaluationDataset({ documents: [document], cases: [generatedCase] });
    await saveEvaluationDataset(root, dataset, { useDatasetId: true });
    const baselineDataset = await loadEvaluationDataset(dataset.evaluationDatasetId, { root });
    const currentDataset = await loadEvaluationDataset(dataset.evaluationDatasetId, { root });
    assert.equal(baselineDataset.evaluationDatasetId, currentDataset.evaluationDatasetId);
    assert.deepEqual(baselineDataset.cases.map((item) => ({ question: item.question,
      expectedBehavior: item.expectedBehavior, expectedEvidence: item.expectedEvidence })),
    currentDataset.cases.map((item) => ({ question: item.question,
      expectedBehavior: item.expectedBehavior, expectedEvidence: item.expectedEvidence })));
    for (const name of ['baseline', 'current']) await saveEvaluationReport(root, dataset, name,
      { cases: dataset.cases, totalCases: dataset.cases.length });
    assert.equal((await loadEvaluationReport(root, dataset.evaluationDatasetId, 'baseline'))
      .evaluationDatasetId, dataset.evaluationDatasetId);
    assert.equal((await loadEvaluationReport(root, dataset.evaluationDatasetId, 'current'))
      .evaluationDatasetId, dataset.evaluationDatasetId);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('exposes typed persistence errors', () => {
  const error = new EvaluationPersistenceError('TEST', 'message');
  assert.equal(error.code, 'TEST');
  assert.equal(error.name, 'EvaluationPersistenceError');
});
