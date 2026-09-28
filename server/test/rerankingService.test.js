import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildRetrievalQuery,
  normalizeResultScores,
  rerankHybridCandidates,
} from '../src/services/rerankingService.js';

test('builds a bounded follow-up query from recent conversation context', () => {
  const query = buildRetrievalQuery('Does that apply during probation?', [
    { role: 'user', content: 'What is the termination notice?' },
    { role: 'assistant', content: 'The agreement states thirty days.' },
  ]);

  assert.match(query, /termination notice/);
  assert.match(query, /probation/);
});

test('normalizes independent score ranges and calculates configured hybrid scores', () => {
  const normalized = normalizeResultScores([
    { chunkId: 'low', score: 0.4 },
    { chunkId: 'high', score: 0.8 },
  ], 'score');
  assert.equal(normalized.get('low'), 0);
  assert.equal(normalized.get('high'), 1);

  const [result] = rerankHybridCandidates({
    semanticChunks: [{ chunkId: 'both', score: 0.8, chunkIndex: 0 }],
    lexicalChunks: [{ chunkId: 'both', lexicalScore: 0.5, chunkIndex: 0 }],
    semanticWeight: 0.7,
    lexicalWeight: 0.3,
  });

  assert.equal(result.normalizedSemanticScore, 0.8);
  assert.equal(result.normalizedLexicalScore, 0.5);
  assert.equal(result.hybridScore, 0.71);
  assert.deepEqual(result.matchedBy, ['semantic', 'lexical']);
});

test('keeps consistent result metadata for semantic-only and lexical-only matches', () => {
  const results = rerankHybridCandidates({
    semanticChunks: [{
      chunkId: 'semantic', documentId: 'one', filename: 'a.pdf',
      text: 'Alpha', score: 0.7, chunkIndex: 0, source: { page: 2 },
    }],
    lexicalChunks: [{
      chunkId: 'lexical', documentId: 'two', filename: 'b.docx',
      text: 'Beta', lexicalScore: 0.9, chunkIndex: 1,
      heading: 'Setup', source: { page: null },
    }],
    lexicalThreshold: 0.5,
  });

  assert.deepEqual(results.find((item) => item.chunkId === 'semantic').matchedBy, ['semantic']);
  assert.deepEqual(results.find((item) => item.chunkId === 'lexical').matchedBy, ['lexical']);
  assert.equal(results.find((item) => item.chunkId === 'lexical').heading, 'Setup');
});

test('uses generic query coverage, exact values, and metadata without repetition boosting', () => {
  const results = rerankHybridCandidates({
    query: 'Where is reference ZX-410 described in section 7.3?',
    semanticChunks: [
      {
        chunkId: 'complete', documentId: 'doc', chunkIndex: 1, score: 0.7,
        text: 'Section 7.3 describes reference ZX-410 and its operating limits.',
        heading: 'Reference ZX-410',
      },
      {
        chunkId: 'repeated', documentId: 'doc', chunkIndex: 0, score: 0.7,
        text: 'reference reference reference reference',
        heading: 'Other material',
      },
    ],
    lexicalChunks: [],
  });

  assert.equal(results[0].chunkId, 'complete');
  assert.ok(results[0].exactMatchScore > results[1].exactMatchScore);
  assert.ok(results[0].metadataMatchScore > results[1].metadataMatchScore);
});

test('is deterministic for equal scores and preserves same chunk IDs from different documents', () => {
  const input = {
    query: 'shared topic',
    semanticChunks: [
      { chunkId: 'shared', documentId: 'b', chunkIndex: 0, score: 0.5, text: 'shared topic' },
      { chunkId: 'shared', documentId: 'a', chunkIndex: 0, score: 0.5, text: 'shared topic' },
    ],
    lexicalChunks: [],
  };

  const first = rerankHybridCandidates(input);
  const second = rerankHybridCandidates(input);

  assert.equal(first.length, 2);
  assert.deepEqual(first, second);
  assert.deepEqual(first.map((item) => item.documentId), ['a', 'b']);
});

test('reranks semantic and lexical candidates without duplicating chunks', () => {
  const results = rerankHybridCandidates({
    semanticChunks: [{ chunkId: 'semantic', score: 0.8, chunkIndex: 1 }],
    lexicalChunks: [
      { chunkId: 'semantic', relevanceScore: 1, chunkIndex: 1 },
      { chunkId: 'identifier', relevanceScore: 1, chunkIndex: 2 },
      { chunkId: 'weak', relevanceScore: 0.1, chunkIndex: 3 },
    ],
    limit: 4,
    lexicalThreshold: 0.5,
  });

  assert.deepEqual(results.map((result) => result.chunkId), [
    'semantic',
    'identifier',
  ]);
});
