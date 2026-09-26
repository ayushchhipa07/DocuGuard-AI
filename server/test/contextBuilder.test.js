import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildLLMContext } from '../src/services/contextBuilder.js';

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
