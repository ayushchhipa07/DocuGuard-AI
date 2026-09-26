import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  EMBEDDING_ERROR_CODES,
  EmbeddingServiceError,
  createEmbeddingService,
} from '../src/services/embeddingService.js';

function createTestService(createEmbedding, overrides = {}) {
  return createEmbeddingService({
    getApiKey: () => 'test-api-key',
    getModel: () => 'text-embedding-test',
    getBatchSize: () => 128,
    createClient: () => ({ embeddings: { create: createEmbedding } }),
    ...overrides,
  });
}

function responseFor(inputs) {
  return {
    data: inputs.map((_text, index) => ({
      index,
      embedding: [index + 0.1, index + 0.2],
    })),
  };
}

test('generates one embedding with the configured model', async () => {
  let capturedRequest;
  const service = createTestService(async (request) => {
    capturedRequest = request;
    return responseFor(request.input);
  });

  const embedding = await service.generateEmbedding('Document chunk');

  assert.deepEqual(embedding, [0.1, 0.2]);
  assert.equal(capturedRequest.model, 'text-embedding-test');
  assert.equal(capturedRequest.encoding_format, 'float');
  assert.deepEqual(capturedRequest.input, ['Document chunk']);
});

test('generates multiple embeddings in one batch and restores index order', async () => {
  let calls = 0;
  const service = createTestService(async ({ input }) => {
    calls += 1;
    return {
      data: input.map((_text, index) => ({
        index,
        embedding: [index, index + 10],
      })).reverse(),
    };
  });

  const embeddings = await service.generateEmbeddings(['one', 'two', 'three']);

  assert.equal(calls, 1);
  assert.deepEqual(embeddings, [[0, 10], [1, 11], [2, 12]]);
});

test('splits large inputs into bounded batches while preserving global order', async () => {
  const batches = [];
  const service = createTestService(async ({ input }) => {
    batches.push(input);
    return responseFor(input);
  }, { getBatchSize: () => 2 });

  const embeddings = await service.generateEmbeddings(['a', 'b', 'c', 'd', 'e']);

  assert.deepEqual(batches, [['a', 'b'], ['c', 'd'], ['e']]);
  assert.deepEqual(embeddings, [
    [0.1, 0.2], [1.1, 1.2], [0.1, 0.2], [1.1, 1.2], [0.1, 0.2],
  ]);
});

test('rejects empty, whitespace, null, undefined, and empty-array inputs offline', async () => {
  let providerCalls = 0;
  const service = createTestService(async () => {
    providerCalls += 1;
    return { data: [] };
  });

  for (const value of ['', '   ', null, undefined]) {
    await assert.rejects(
      service.generateEmbedding(value),
      (error) => error.code === EMBEDDING_ERROR_CODES.INVALID_INPUT,
    );
  }
  await assert.rejects(
    service.generateEmbeddings([]),
    (error) => error.code === EMBEDDING_ERROR_CODES.INVALID_INPUT,
  );
  assert.equal(providerCalls, 0);
});

test('deduplicates identical chunk text within one ingestion operation', async () => {
  let capturedInput;
  const service = createTestService(async ({ input }) => {
    capturedInput = input;
    return responseFor(input);
  });
  const chunks = [
    { chunkId: 'c0', text: 'Repeated text' },
    { chunkId: 'c1', text: 'Unique text' },
    { chunkId: 'c2', text: 'Repeated text' },
  ];

  const embedded = await service.embedChunks(chunks);

  assert.deepEqual(capturedInput, ['Repeated text', 'Unique text']);
  assert.deepEqual(embedded.map((chunk) => chunk.embedding), [
    [0.1, 0.2], [1.1, 1.2], [0.1, 0.2],
  ]);
  assert.deepEqual(embedded.map((chunk) => chunk.chunkId), ['c0', 'c1', 'c2']);
});

test('maps provider failures to safe embedding errors', async () => {
  const service = createTestService(async () => {
    throw new Error('sensitive provider detail');
  });

  await assert.rejects(
    service.generateEmbedding('text'),
    (error) => {
      assert.ok(error instanceof EmbeddingServiceError);
      assert.equal(error.code, EMBEDDING_ERROR_CODES.API_FAILURE);
      assert.equal(error.message, 'Embedding provider request failed');
      return true;
    },
  );
});

test('rejects missing API configuration before creating a provider client', async () => {
  let clientCreated = false;
  const service = createTestService(async () => ({ data: [] }), {
    getApiKey: () => 'your_api_key_here',
    createClient: () => {
      clientCreated = true;
      return { embeddings: { create: async () => ({ data: [] }) } };
    },
  });

  await assert.rejects(
    service.generateEmbedding('text'),
    (error) => error.code === EMBEDDING_ERROR_CODES.MISSING_API_KEY,
  );
  assert.equal(clientCreated, false);
});

test('rejects a missing embedding model before creating a provider client', async () => {
  let clientCreated = false;
  const service = createTestService(async () => ({ data: [] }), {
    getModel: () => 'not-configured',
    createClient: () => {
      clientCreated = true;
      return { embeddings: { create: async () => ({ data: [] }) } };
    },
  });

  await assert.rejects(
    service.generateEmbedding('text'),
    (error) => error.code === EMBEDDING_ERROR_CODES.MISSING_MODEL,
  );
  assert.equal(clientCreated, false);
});

test('classifies embedding rate limits and timeouts safely', async () => {
  const rateLimited = createTestService(async () => {
    const error = new Error('provider rate-limit detail');
    error.status = 429;
    throw error;
  });
  const timedOut = createTestService(async () => {
    const error = new Error('provider timeout detail');
    error.name = 'APIConnectionTimeoutError';
    throw error;
  });

  await assert.rejects(
    rateLimited.generateEmbedding('text'),
    (error) => error.code === EMBEDDING_ERROR_CODES.RATE_LIMITED,
  );
  await assert.rejects(
    timedOut.generateEmbedding('text'),
    (error) => error.code === EMBEDDING_ERROR_CODES.TIMEOUT,
  );
});

test('rejects malformed embedding responses', async () => {
  const service = createTestService(async () => ({
    data: [{ index: 0, embedding: [] }],
  }));

  await assert.rejects(
    service.generateEmbedding('text'),
    (error) => error.code === EMBEDDING_ERROR_CODES.MALFORMED_RESPONSE,
  );
});
