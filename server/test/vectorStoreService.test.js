import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  VECTOR_STORE_ERROR_CODES,
  createVectorId,
  createVectorStoreService,
} from '../src/services/vectorStoreService.js';

function createMockClient(overrides = {}) {
  return {
    collectionExists: async () => ({ exists: true }),
    createCollection: async () => true,
    getCollection: async () => ({
      config: { params: { vectors: { size: 3, distance: 'Cosine' } } },
    }),
    upsert: async () => true,
    delete: async () => true,
    query: async () => ({ points: [] }),
    ...overrides,
  };
}

function createService(client, overrides = {}) {
  return createVectorStoreService({
    getUrl: () => 'http://127.0.0.1:6333',
    getApiKey: () => '',
    getCollectionName: () => 'docuguard_test',
    getRequestTimeoutMs: () => 5_000,
    createClient: () => client,
    logger: { error() {} },
    ...overrides,
  });
}

function createChunk(index = 0) {
  return {
    chunkId: `document-1:chunk:${index}`,
    chunkIndex: index,
    text: `Chunk ${index} text`,
    source: { page: index + 1 },
  };
}

test('creates a configured Qdrant client without exposing an absent API key', async () => {
  let clientOptions;
  const client = createMockClient({ collectionExists: async () => ({ exists: false }) });
  const service = createService(client, {
    createClient: (options) => {
      clientOptions = options;
      return client;
    },
  });

  await service.initializeCollection(3);

  assert.deepEqual(clientOptions, {
    url: 'http://127.0.0.1:6333/',
    timeout: 5_000,
    checkCompatibility: false,
  });
});

test('keeps a matching existing cosine collection', async () => {
  let createCalls = 0;
  const client = createMockClient({
    createCollection: async () => { createCalls += 1; },
  });

  await createService(client).initializeCollection(3);
  assert.equal(createCalls, 0);
});

test('creates a missing collection using the real embedding dimensions', async () => {
  let creation;
  const client = createMockClient({
    collectionExists: async () => ({ exists: false }),
    createCollection: async (...args) => { creation = args; },
  });

  await createService(client).initializeCollection(1536);

  assert.deepEqual(creation, [
    'docuguard_test',
    { vectors: { size: 1536, distance: 'Cosine' } },
  ]);
});

test('rejects an existing collection with incompatible vector dimensions', async () => {
  const client = createMockClient({
    getCollection: async () => ({
      config: { params: { vectors: { size: 2, distance: 'Cosine' } } },
    }),
  });

  await assert.rejects(
    createService(client).initializeCollection(3),
    (error) => error.code === VECTOR_STORE_ERROR_CODES.DIMENSION_MISMATCH,
  );
});

test('upserts multiple chunks with deterministic IDs and required payload', async () => {
  const upserts = [];
  const deletions = [];
  const client = createMockClient({
    upsert: async (...args) => { upserts.push(args); },
    delete: async (...args) => { deletions.push(args); },
  });
  const service = createService(client);
  const request = {
    documentId: 'document-1',
    chunks: [createChunk(0), createChunk(1)],
    embeddings: [[0.1, 0.2, 0.3], [0.4, 0.5, 0.6]],
    metadata: { filename: 'policy.pdf' },
  };

  const first = await service.upsertDocumentChunks(request);
  await service.upsertDocumentChunks(request);

  assert.deepEqual(first, { pointCount: 2, vectorSize: 3 });
  assert.equal(upserts.length, 2);
  assert.equal(deletions.length, 2);
  assert.deepEqual(
    upserts[0][1].points.map((point) => point.id),
    upserts[1][1].points.map((point) => point.id),
  );
  assert.deepEqual(upserts[0][1].points[0].payload, {
    documentId: 'document-1',
    chunkId: 'document-1:chunk:0',
    chunkIndex: 0,
    text: 'Chunk 0 text',
    filename: 'policy.pdf',
    page: 1,
  });
  assert.equal(upserts[0][1].wait, true);
  assert.deepEqual(deletions[0][1].filter, {
    must: [{ key: 'documentId', match: { value: 'document-1' } }],
    must_not: [{ has_id: upserts[0][1].points.map((point) => point.id) }],
  });
});

test('round-trips spreadsheet source metadata through Qdrant payloads', async () => {
  let payload;
  const client = createMockClient({
    upsert: async (_collection, request) => { payload = request.points[0].payload; },
    query: async () => ({ points: [{ score: 0.9, payload }] }),
  });
  const service = createService(client);
  const chunk = {
    ...createChunk(0),
    source: { page: null, sheetName: 'March Sales', rowStart: 12, rowEnd: 18,
      columnStart: 'A', columnEnd: 'F', regionId: 'region-1', headers: ['Product', 'Revenue'] },
    sourceType: 'xlsx',
  };
  await service.upsertDocumentChunks({ documentId: 'document-1', chunks: [chunk],
    embeddings: [[0.1, 0.2, 0.3]], metadata: { filename: 'Sales.xlsx' } });
  assert.equal(payload.sheetName, 'March Sales');
  assert.equal(payload.rowStart, 12);
  assert.deepEqual(payload.headers, ['Product', 'Revenue']);

  const [result] = await service.searchRelevantChunks({ queryVector: [0.1, 0.2, 0.3],
    documentIds: ['document-1'], topK: 4, scoreThreshold: 0.2 });
  assert.equal(result.source.sheetName, 'March Sales');
  assert.equal(result.source.rowEnd, 18);
  assert.equal(result.columnEnd, 'F');
});

test('generates stable Qdrant-compatible UUIDs from document and chunk IDs', () => {
  const first = createVectorId('doc', 'chunk');
  assert.equal(first, createVectorId('doc', 'chunk'));
  assert.notEqual(first, createVectorId('doc', 'other'));
  assert.match(
    first,
    /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
});

test('rejects chunk and embedding length or dimension mismatches before upsert', async () => {
  const service = createService(createMockClient());

  await assert.rejects(
    service.upsertDocumentChunks({
      documentId: 'document-1',
      chunks: [createChunk(0)],
      embeddings: [],
      metadata: { filename: 'policy.pdf' },
    }),
    (error) => error.code === VECTOR_STORE_ERROR_CODES.INVALID_INPUT,
  );
  await assert.rejects(
    service.upsertDocumentChunks({
      documentId: 'document-1',
      chunks: [createChunk(0), createChunk(1)],
      embeddings: [[0.1, 0.2], [0.3]],
      metadata: { filename: 'policy.pdf' },
    }),
    (error) => error.code === VECTOR_STORE_ERROR_CODES.DIMENSION_MISMATCH,
  );
});

test('deletes every vector belonging to one document by payload filter', async () => {
  let deletion;
  const client = createMockClient({
    delete: async (...args) => { deletion = args; },
  });

  const result = await createService(client).deleteDocumentVectors('document-1');

  assert.deepEqual(result, { deleted: true });
  assert.deepEqual(deletion, [
    'docuguard_test',
    {
      wait: true,
      filter: {
        must: [{ key: 'documentId', match: { value: 'document-1' } }],
      },
    },
  ]);
});

test('maps Qdrant initialization, upsert, and delete failures to safe errors', async () => {
  const initialization = createService(createMockClient({
    collectionExists: async () => { throw new Error('connection secret'); },
  }));
  await assert.rejects(
    initialization.initializeCollection(3),
    (error) => (
      error.code === VECTOR_STORE_ERROR_CODES.UNAVAILABLE
      && !error.message.includes('connection secret')
    ),
  );

  const upsert = createService(createMockClient({
    upsert: async () => { throw new Error('upsert secret'); },
  }));
  await assert.rejects(
    upsert.upsertDocumentChunks({
      documentId: 'document-1',
      chunks: [createChunk(0)],
      embeddings: [[0.1, 0.2, 0.3]],
      metadata: { filename: 'policy.pdf' },
    }),
    (error) => error.code === VECTOR_STORE_ERROR_CODES.UNAVAILABLE,
  );

  const deletion = createService(createMockClient({
    delete: async () => { throw new Error('delete secret'); },
  }));
  await assert.rejects(
    deletion.deleteDocumentVectors('document-1'),
    (error) => error.code === VECTOR_STORE_ERROR_CODES.UNAVAILABLE,
  );
});

test('searches with top-K, score threshold, and an explicit multi-document filter', async () => {
  let queryCall;
  const client = createMockClient({
    query: async (...args) => {
      queryCall = args;
      return {
        points: [
          { id: 'one', score: 0.91, payload: {
            documentId: 'document-2', chunkId: 'chunk-2', chunkIndex: 1,
            text: 'Employees receive twelve casual leaves.',
            filename: 'leave-policy.docx',
          } },
          { id: 'duplicate', score: 0.89, payload: {
            documentId: 'document-2', chunkId: 'chunk-2', chunkIndex: 1,
            text: 'Employees receive twelve casual leaves.',
            filename: 'leave-policy.docx',
          } },
        ],
      };
    },
  });

  const results = await createService(client).searchRelevantChunks({
    queryVector: [0.1, 0.2, 0.3],
    documentIds: ['document-1', 'document-2'],
    topK: 4,
    scoreThreshold: 0.35,
  });

  assert.equal(results.length, 1);
  assert.equal(results[0].score, 0.91);
  assert.equal(results[0].filename, 'leave-policy.docx');
  assert.deepEqual(queryCall, [
    'docuguard_test',
    {
      query: [0.1, 0.2, 0.3],
      filter: { must: [{
        key: 'documentId', match: { any: ['document-1', 'document-2'] },
      }] },
      limit: 4,
      score_threshold: 0.35,
      with_payload: true,
      with_vector: false,
    },
  ]);
});

test('rejects malformed or out-of-scope Qdrant search results', async () => {
  const client = createMockClient({
    query: async () => ({ points: [{
      score: 0.9,
      payload: {
        documentId: 'other-document', chunkId: 'chunk', chunkIndex: 0,
        text: 'Private content', filename: 'private.pdf',
      },
    }] }),
  });

  await assert.rejects(
    createService(client).searchRelevantChunks({
      queryVector: [0.1, 0.2, 0.3],
      documentIds: ['allowed-document'],
      topK: 3,
      scoreThreshold: 0.35,
    }),
    (error) => error.code === VECTOR_STORE_ERROR_CODES.MALFORMED_RESPONSE,
  );
});

test('maps Qdrant query failures to a safe unavailable error', async () => {
  const client = createMockClient({
    query: async () => { throw new Error('private network detail'); },
  });

  await assert.rejects(
    createService(client).searchRelevantChunks({
      queryVector: [0.1, 0.2, 0.3],
      documentIds: ['document-1'],
      topK: 3,
      scoreThreshold: 0.35,
    }),
    (error) => (
      error.code === VECTOR_STORE_ERROR_CODES.UNAVAILABLE
      && !error.message.includes('private network detail')
    ),
  );
});
