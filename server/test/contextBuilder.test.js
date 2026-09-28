import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildLLMContext, buildLLMContextWithDiagnostics } from '../src/services/contextBuilder.js';

function chunk(id, text, score, index = 0) {
  return { chunkId: id, documentId: 'document-1', chunkIndex: index, text, score };
}

test('orders semantic results, removes duplicates, and enforces context limits', () => {
  const repeated = 'A'.repeat(120);
  const result = buildLLMContext([
    chunk('low', 'Lower ranked context', 0.5, 2),
    chunk('high', repeated, 0.9, 0),
    chunk('high', repeated, 0.8, 0),
    chunk('near', `${repeated} extra`, 0.7, 1),
  ], { maxChunks: 3, maxCharacters: 140 });

  assert.deepEqual(result.map((item) => item.chunkId), ['high', 'low']);
  assert.ok(result.reduce((sum, item) => sum + item.text.length, 0) <= 140);
});

test('returns no context for empty search results', () => {
  assert.deepEqual(buildLLMContext([]), []);
});

test('preserves multiple complete chunks and their source metadata', () => {
  const input = [
    { ...chunk('a', 'First required fact.', 0.9), heading: 'Overview',
      section: 'Limits', subsection: 'Upper', source: { page: 3 } },
    { ...chunk('b', 'Second required fact.', 0.8, 1), source: { page: 4 } },
  ];
  const result = buildLLMContextWithDiagnostics(input,
    { maxChunks: 2, maxCharacters: 100, maxTokens: 100 });
  assert.deepEqual(result.chunks.map((item) => item.chunkId), ['a', 'b']);
  assert.equal(result.chunks[0].subsection, 'Upper');
  assert.equal(result.diagnostics.omitted.length, 0);
});

test('never silently truncates a chunk when the context budget is exhausted', () => {
  const result = buildLLMContextWithDiagnostics([
    chunk('large', 'A'.repeat(120), 0.9), chunk('small', 'Useful fact.', 0.8, 1),
  ], { maxChunks: 2, maxCharacters: 40, maxTokens: 10 });
  assert.deepEqual(result.chunks.map((item) => item.chunkId), ['small']);
  assert.deepEqual(result.diagnostics.omitted.map((item) => item.chunkId), ['large']);
  assert.equal(result.diagnostics.truncated, false);
});

test('uses deterministic ordering when scores are tied', () => {
  const result = buildLLMContext([
    { ...chunk('b', 'Second.', 0.8, 0), documentId: 'd2' },
    { ...chunk('a', 'First.', 0.8, 0), documentId: 'd1' },
  ]);
  assert.deepEqual(result.map((item) => item.chunkId), ['a', 'b']);
});
