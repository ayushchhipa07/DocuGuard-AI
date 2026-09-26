import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NOT_FOUND_ANSWER } from '../src/services/groundingService.js';
import {
  compareEvaluationReports,
  createRagEvaluationService,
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
  assert.deepEqual(report.failures, []);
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
  assert.deepEqual(report.failures[0].failureCategories, [
    'invalid_negative_case',
  ]);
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
    'falseAnswerRate',
  ]);
});
