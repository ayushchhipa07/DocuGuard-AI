import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildRetrievalQuery,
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
