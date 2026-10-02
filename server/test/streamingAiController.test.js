import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { createStreamChatController } from '../src/controllers/aiController.js';
import { AI_ERROR_CODES, AiServiceError } from '../src/services/aiService.js';
import { NOT_FOUND_ANSWER, UNVERIFIED_ANSWER } from '../src/services/groundingService.js';

const storedDocument = {
  documentId: 'document-123',
  filename: 'policy.pdf',
  chunks: [{
    chunkId: 'document-123:chunk:0',
    documentId: 'document-123',
    text: 'Employees receive twelve leave days.',
    source: { page: 2 },
  }],
};

class StreamResponse extends EventEmitter {
  constructor() {
    super();
    this.statusCode = null;
    this.body = null;
    this.headers = {};
    this.headersSent = false;
    this.writableEnded = false;
    this.destroyed = false;
    this.output = '';
  }

  status(code) { this.statusCode = code; return this; }
  set(headers) { Object.assign(this.headers, headers); return this; }
  flushHeaders() { this.headersSent = true; }
  flush() {}
  write(chunk) { this.output += chunk; return true; }
  json(body) { this.body = body; this.headersSent = true; return this; }
  end() { this.writableEnded = true; }
}

function parseEvents(response) {
  return response.output
    .split(/\n\n/)
    .filter(Boolean)
    .map((block) => JSON.parse(block.replace(/^data: /, '')));
}

function createRequest(body) {
  const request = new EventEmitter();
  request.body = body;
  return request;
}

function createController(overrides = {}) {
  return createStreamChatController({
    getDocuments: () => [storedDocument],
    embedQuery: async () => [0.1, 0.2],
    searchChunks: async () => storedDocument.chunks.map((chunk) => ({
      ...chunk, filename: storedDocument.filename, score: 0.9,
    })),
    assessAnswer: () => ({ grounded: true, coverage: 1 }),
    ...overrides,
  });
}

test('streams incremental text and sends sources only in the final event', async () => {
  let generationCalls = 0;
  const controller = createController({
    aiService: {
      async *streamResponse() {
        generationCalls += 1;
        yield 'Twelve ';
        yield 'days.';
      },
    },
  });
  const response = new StreamResponse();
  await controller(
    createRequest({ prompt: 'How much leave?', documentIds: ['document-123'] }),
    response,
    assert.fail,
  );

  const events = parseEvents(response);
  assert.deepEqual(events.slice(0, 2), [
    { type: 'text', content: 'Twelve ' },
    { type: 'text', content: 'days.' },
  ]);
  assert.equal(events[0].sources, undefined);
  assert.equal(events[2].type, 'done');
  assert.equal(events[2].grounded, true);
  assert.equal(events[2].sources[0].filename, 'policy.pdf');
  assert.match(response.headers['Content-Type'], /text\/event-stream/);
  assert.equal(generationCalls, 1);
});

test('rejects empty questions and expired documents before streaming starts', async () => {
  const controller = createController({ getDocuments: () => [null] });
  const emptyResponse = new StreamResponse();
  await controller(
    createRequest({ prompt: '   ', documentIds: ['document-123'] }),
    emptyResponse,
    assert.fail,
  );
  assert.equal(emptyResponse.statusCode, 400);
  assert.equal(emptyResponse.body.code, 'INVALID_QUESTION');
  assert.equal(emptyResponse.output, '');

  const missingResponse = new StreamResponse();
  await controller(
    createRequest({ prompt: 'Question', documentIds: ['expired'] }),
    missingResponse,
    assert.fail,
  );
  assert.equal(missingResponse.statusCode, 404);
  assert.equal(missingResponse.body.code, 'DOCUMENT_NOT_FOUND');
  assert.equal(missingResponse.output, '');
});

test('returns the controlled not-found answer without starting answer generation', async () => {
  let generationCalled = false;
  const controller = createController({
    searchChunks: async () => [],
    aiService: { async *streamResponse() { generationCalled = true; yield 'unused'; } },
  });
  const response = new StreamResponse();
  await controller(
    createRequest({ prompt: 'Unrelated question', documentIds: ['document-123'] }),
    response,
    assert.fail,
  );

  assert.equal(generationCalled, false);
  assert.deepEqual(parseEvents(response), [
    { type: 'text', content: NOT_FOUND_ANSWER },
    { type: 'done', grounded: false, sources: [] },
  ]);
});

test('reports a distinct validation result instead of claiming no context was found', async () => {
  const controller = createController({
    assessAnswer: () => ({ grounded: false, coverage: 0.2, unsupportedNumbers: [], unsupportedCapitalizedTerms: [] }),
    aiService: { async *streamResponse() { yield 'Unverified draft'; } },
  });
  const response = new StreamResponse();
  await controller(
    createRequest({ prompt: 'Question', documentIds: ['document-123'] }),
    response,
    assert.fail,
  );

  const events = parseEvents(response);
  assert.deepEqual(events.slice(-2), [
    { type: 'replace', content: UNVERIFIED_ANSWER },
    { type: 'done', grounded: false, sources: [], reasonCode: 'ANSWER_VALIDATION_FAILED' },
  ]);
});

test('preserves partial output and emits a safe error event after stream failure', async () => {
  const controller = createController({
    aiService: {
      async *streamResponse() {
        yield 'Partial answer';
        throw new AiServiceError(AI_ERROR_CODES.RATE_LIMITED, 'provider secret');
      },
    },
  });
  const response = new StreamResponse();
  await controller(
    createRequest({ prompt: 'Question', documentIds: ['document-123'] }),
    response,
    assert.fail,
  );

  assert.deepEqual(parseEvents(response), [
    { type: 'text', content: 'Partial answer' },
    {
      type: 'error',
      code: 'RATE_LIMITED',
      message: 'The AI service is busy. Please try again shortly',
    },
  ]);
});

test('aborts the provider stream when the client disconnects', async () => {
  let providerSignal;
  const controller = createController({
    aiService: {
      async *streamResponse(_prompt, { signal }) {
        providerSignal = signal;
        yield 'Started';
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
        const error = new Error('aborted');
        error.name = 'AbortError';
        throw error;
      },
    },
  });
  const request = createRequest({ prompt: 'Question', documentIds: ['document-123'] });
  const response = new StreamResponse();
  const operation = controller(request, response, assert.fail);

  while (!providerSignal) await new Promise((resolve) => setImmediate(resolve));
  response.emit('close');
  await operation;

  assert.equal(providerSignal.aborted, true);
  assert.deepEqual(parseEvents(response), [{ type: 'text', content: 'Started' }]);
});
