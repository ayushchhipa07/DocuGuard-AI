import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NOT_FOUND_ANSWER } from '../src/services/groundingService.js';
import {
  assessAbstention,
  compareEvaluationReports,
  createRagEvaluationService,
  evaluateExactValues,
  generateEvaluationDatasetCases,
} from '../src/services/ragEvaluationService.js';

const chunk = {
  chunkId: 'document-1:chunk:0', documentId: 'document-1', chunkIndex: 0,
  text: 'The service warranty lasts twenty-four months.', score: 0.9,
  source: { page: 2 },
};

test('evaluates dynamically generated positive and negative document cases', async () => {
  const service = createRagEvaluationService({
    generateCases: async () => [
      {
        category: 'factual', question: 'How long is the warranty?',
        expectedAnswer: 'The service warranty lasts twenty-four months.',
        supportingChunkIds: [chunk.chunkId], shouldAnswer: true,
      },
      {
        category: 'negative', question: 'What is the office address?',
        expectedAnswer: '', supportingChunkIds: [], shouldAnswer: false,
      },
    ],
    assessGroundedAnswer: () => ({ grounded: true, coverage: 1 }),
  });
  const report = await service.evaluateDocument({
    document: { documentId: 'document-1', filename: 'manual.docx', chunks: [chunk] },
    retrieve: async ({ question }) => question.includes('warranty') ? [chunk] : [],
    answer: async ({ retrievedChunks }) => retrievedChunks.length
      ? {
        answer: 'The service warranty lasts twenty-four months.',
        grounded: true,
        sources: [{ chunkId: chunk.chunkId }],
      }
      : { answer: NOT_FOUND_ANSWER, grounded: false, sources: [] },
  });

  assert.equal(report.evaluationCases, 2);
  assert.equal(report.retrieval.recallAt1, 1);
  assert.equal(report.answerAccuracy, 1);
  assert.equal(report.abstentionAccuracy, 1);
  assert.equal(report.falseAnswerRate, 0);
  assert.equal(report.sourceAccuracy, 1);
  assert.equal(Object.values(report.failures).reduce((sum, count) => sum + count, 0), 0);
});

test('reports N/A instead of inventing metrics without meaningful ground truth', async () => {
  const service = createRagEvaluationService({
    generateCases: async () => [{
      category: 'negative', question: 'Absent?', expectedAnswer: '',
      supportingChunkIds: [], shouldAnswer: false,
    }],
  });
  const report = await service.evaluateDocument({
    document: { documentId: 'document-1', filename: 'empty-scope.docx', chunks: [chunk] },
    retrieve: async () => [],
    answer: async () => ({ answer: NOT_FOUND_ANSWER, grounded: false, sources: [] }),
  });

  assert.equal(report.retrieval.recallAt1, 'N/A');
  assert.equal(report.answerAccuracy, 'N/A');
});

test('marks an accidentally answerable negative as invalid test data', async () => {
  const service = createRagEvaluationService({
    generateCases: async () => [{
      category: 'negative', question: 'What settings are restored?',
      expectedAnswer: '', supportingChunkIds: [], shouldAnswer: false,
    }],
    assessGroundedAnswer: () => ({ grounded: true, coverage: 1 }),
  });
  const report = await service.evaluateDocument({
    document: { documentId: 'document-1', filename: 'manual.docx', chunks: [chunk] },
    retrieve: async () => [chunk],
    answer: async () => ({
      answer: 'The document states the restored settings.',
      grounded: true,
      sources: [{ chunkId: chunk.chunkId }],
    }),
  });

  assert.equal(report.validEvaluationCases, 0);
  assert.equal(report.abstentionAccuracy, 'N/A');
  assert.equal(report.failures.invalid_evaluation_case, 1);
});

test('compares evaluation reports and identifies metric regressions', () => {
  const previous = {
    document: 'manual.docx',
    retrieval: { recallAt1: 0.5, recallAt3: 0.8, recallAt5: 'N/A', mrr: 0.7 },
    answerAccuracy: 0.7,
    groundedAnswerRate: 0.8,
    abstentionAccuracy: 0.9,
    falseAnswerRate: 0.1,
    sourceAccuracy: 0.8,
  };
  const current = {
    ...previous,
    retrieval: { ...previous.retrieval, recallAt1: 0.75, recallAt3: 0.75 },
    falseAnswerRate: 0.2,
  };

  const comparison = compareEvaluationReports(previous, current);

  assert.equal(comparison.comparableDocuments, true);
  assert.equal(comparison.metrics['retrieval.recallAt1'].delta, 0.25);
  assert.equal(comparison.metrics['retrieval.recallAt5'].delta, 'N/A');
  assert.deepEqual(comparison.regressions, [
    'retrieval.recallAt3',
    'abstention.falseAnswerRate',
  ]);
});

test('separates candidate and reranked metrics and classifies reranking failures', async () => {
  const service = createRagEvaluationService({
    generateCases: async () => [{
      category: 'ambiguous', question: 'Which chunk is complete?',
      expectedAnswer: 'The complete value is 42.',
      supportingChunkIds: [chunk.chunkId], shouldAnswer: true,
    }],
  });
  const distractor = { ...chunk, chunkId: 'document-1:chunk:other', text: 'Partial value.' };
  const report = await service.evaluateDocument({
    document: { documentId: 'document-1', filename: 'manual.docx', chunks: [chunk] },
    retrieve: async () => ({
      candidates: [chunk, distractor],
      reranked: [distractor],
      context: [distractor],
    }),
    answer: async () => ({ answer: NOT_FOUND_ANSWER, grounded: false, sources: [] }),
  });

  assert.equal(report.retrieval.recallAt1, 1);
  assert.equal(report.reranking.recallAt1, 0);
  assert.ok(report.cases[0].failureTypes.includes('RERANKING_FAILURE'));
});

test('maps dynamic cases to document evidence and preserves structure', async () => {
  const cases = await generateEvaluationDatasetCases([
    { documentId: 'document-1', filename: 'manual.docx', chunks: [chunk] },
  ], { generateCases: async () => [{ category: 'section_structure', question: 'Warranty?',
    expectedAnswer: chunk.text, supportingChunkIds: [chunk.chunkId], shouldAnswer: true }] });
  assert.equal(cases[0].expectedEvidence[0].page, 2);
  assert.equal(cases[0].expectedDocumentIds[0], 'document-1');
});

test('checks exact values deterministically without an LLM judge', () => {
  assert.equal(evaluateExactValues('Version 3.2 costs ₹1,25,000.',
    'Version 3.2 costs ₹1,25,000.').accuracy, 1);
  assert.ok(evaluateExactValues('The value is 18%.', 'The value is 80%.').accuracy < 1);
});

test('accepts varied abstention wording and rejects unrelated citations', () => {
  assert.equal(assessAbstention({ answer: 'That detail is not stated in the uploaded documents.',
    grounded: false, sources: [] }).correct, true);
  assert.equal(assessAbstention({ answer: 'That detail is not stated.', grounded: false,
    sources: [{ chunkId: 'unrelated' }] }).correct, false);
});

test('reports multi-chunk partial context coverage and rank improvements', async () => {
  const second = { ...chunk, chunkId: 'document-1:chunk:1', chunkIndex: 1,
    text: 'Support is available by email.' };
  const distractor = { ...chunk, chunkId: 'document-1:chunk:2', text: 'Other details.' };
  const service = createRagEvaluationService({ generateCases: async () => [{
    type: 'MULTI_CHUNK', question: 'Summarize warranty and support.',
    expectedAnswer: `${chunk.text} ${second.text}`,
    expectedChunkIds: [chunk.chunkId, second.chunkId], expectedBehavior: 'ANSWER',
  }], assessGroundedAnswer: () => ({ grounded: true, coverage: 1 }) });
  const report = await service.evaluateDocument({ document: { documentId: 'document-1',
    filename: 'manual.docx', chunks: [chunk, second, distractor] },
  retrieve: async () => ({ candidates: [distractor, chunk, second],
    reranked: [chunk, second, distractor], context: [chunk] }),
  answer: async () => ({ answer: chunk.text, grounded: true,
    sources: [{ documentId: chunk.documentId, chunkId: chunk.chunkId }] }) });
  assert.equal(report.cases[0].evidenceCoverage, 0.5);
  assert.equal(report.cases[0].rankImprovement, 'improved');
  assert.equal(report.cases[0].failureType, 'ANSWER_FAILURE');
});

test('detects configured recall regression while tolerating a small drop', () => {
  const oldReport = { documents: [{ documentHash: 'a' }], retrieval: { recallAt5: 0.9 } };
  const small = { documents: oldReport.documents, retrieval: { recallAt5: 0.87 } };
  const large = { documents: oldReport.documents, retrieval: { recallAt5: 0.7 } };
  assert.equal(compareEvaluationReports(oldReport, small, { maxRecallDrop: 0.05 }).status,
    'NO CONFIGURED REGRESSION');
  assert.equal(compareEvaluationReports(oldReport, large, { maxRecallDrop: 0.05 }).status,
    'REGRESSION DETECTED');
});
