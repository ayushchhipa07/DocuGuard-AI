import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reindexDocuments } from '../src/services/reindexService.js';

test('reindexes stored chunks idempotently while preserving document identity', async () => {
  const document = {
    documentId: 'document-1',
    filename: 'manual.docx',
    chunkCount: 1,
    chunks: [{
      documentId: 'document-1', chunkId: 'document-1:chunk:0',
      chunkIndex: 0, text: 'Configuration details.',
    }],
  };
  const indexCalls = [];
  let saved;
  const dependencies = {
    getStoredDocument: () => document,
    getAllDocuments: () => [document],
    embedChunks: async (chunks) => chunks.map((chunk) => ({
      ...chunk, embedding: [0.1, 0.2],
    })),
    indexChunks: async (request) => {
      indexCalls.push(request);
      return { pointCount: request.chunks.length };
    },
    persistDocument: (updated) => {
      saved = updated;
      return updated;
    },
  };

  const first = await reindexDocuments(['document-1'], dependencies);
  const second = await reindexDocuments(['document-1'], dependencies);

  assert.equal(first[0].documentId, 'document-1');
  assert.equal(second[0].documentId, 'document-1');
  assert.equal(indexCalls[0].chunks[0].chunkId, indexCalls[1].chunks[0].chunkId);
  assert.equal(saved.indexedChunkCount, 1);
});
