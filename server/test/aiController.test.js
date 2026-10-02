import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createChatController } from '../src/controllers/aiController.js';
import { NOT_FOUND_ANSWER, UNVERIFIED_ANSWER } from '../src/services/groundingService.js';
import { AI_ERROR_CODES, AiServiceError } from '../src/services/aiService.js';
import {
  EMBEDDING_ERROR_CODES,
  EmbeddingServiceError,
} from '../src/services/embeddingService.js';

const storedDocument = {
  documentId: 'document-123',
  filename: 'employee-policy.pdf',
  chunks: [{
    chunkId: 'document-123:chunk:0', documentId: 'document-123', chunkIndex: 0,
    text: 'The notice period is thirty days for permanent employees.', source: { page: 4 },
  }],
};

function createResponse() {
  return { statusCode: null, body: null, status(statusCode) { this.statusCode = statusCode; return this; }, json(body) { this.body = body; return this; } };
}

async function executeController(controller, body) {
  const response = createResponse();
  let nextError;
  await controller({ body }, response, (error) => { nextError = error; });
  assert.equal(nextError, undefined);
  return response;
}

function createGroundedController(overrides = {}) {
  return createChatController({
    getDocuments: () => [storedDocument],
    embedQuery: async () => [0.1, 0.2],
    searchChunks: async () => storedDocument.chunks.map((chunk) => ({
      ...chunk, filename: storedDocument.filename, score: 0.9,
    })),
    assessAnswer: () => ({ grounded: true, coverage: 1 }),
    aiService: {
      async generateResponse() {
        return { answer: 'The notice period is thirty days.' };
      },
    },
    ...overrides,
  });
}

test('returns a grounded answer with genuine source metadata and bounded history', async () => {
  let capturedOptions;
  const controller = createGroundedController({ aiService: { async generateResponse(_prompt, options) { capturedOptions = options; return { answer: 'The notice period is thirty days.' }; } } });
  const history = Array.from({ length: 8 }, (_, index) => ({ role: index % 2 === 0 ? 'user' : 'assistant', content: `Message ${index}` }));
  const response = await executeController(controller, { prompt: 'What is the notice period?', documentIds: [storedDocument.documentId], history });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body, {
    success: true, answer: 'The notice period is thirty days.', grounded: true,
    sources: [{
      documentId: 'document-123', filename: 'employee-policy.pdf',
      chunkId: 'document-123:chunk:0', page: 4, heading: null, section: null,
      subsection: null,
      excerpt: 'The notice period is thirty days for permanent employees.',
    }],
  });
  assert.equal(capturedOptions.conversationHistory.length, 6);
  assert.equal(capturedOptions.chunks.length, 1);
});

test('generates one query embedding and performs one filtered vector search', async () => {
  let embeddingCalls = 0;
  let searchCalls = 0;
  let searchRequest;
  const controller = createGroundedController({
    embedQuery: async () => { embeddingCalls += 1; return [0.1, 0.2]; },
    searchChunks: async (request) => {
      searchCalls += 1;
      searchRequest = request;
      return [{ ...storedDocument.chunks[0], filename: storedDocument.filename, score: 0.88 }];
    },
  });

  await executeController(controller, {
    prompt: 'What is the notice period?',
    documentIds: [storedDocument.documentId],
  });

  assert.equal(embeddingCalls, 1);
  assert.equal(searchCalls, 1);
  assert.deepEqual(searchRequest.documentIds, [storedDocument.documentId]);
});

test('does not embed or search unauthorized or expired document IDs', async () => {
  let retrievalCalls = 0;
  const controller = createChatController({
    getDocuments: () => [null],
    embedQuery: async () => { retrievalCalls += 1; return [0.1]; },
    searchChunks: async () => { retrievalCalls += 1; return []; },
  });
  const response = await executeController(controller, {
    prompt: 'Private question', documentIds: ['not-authorized'],
  });

  assert.equal(response.statusCode, 404);
  assert.equal(retrievalCalls, 0);
});

test('returns a safe error when query embedding generation fails', async () => {
  const controller = createGroundedController({
    embedQuery: async () => {
      throw new EmbeddingServiceError(
        EMBEDDING_ERROR_CODES.API_FAILURE,
        'private provider detail',
      );
    },
  });
  const response = await executeController(controller, {
    prompt: 'What is the notice period?', documentIds: [storedDocument.documentId],
  });

  assert.deepEqual(response.body, {
    success: false,
    code: 'RETRIEVAL_EMBEDDING_FAILED',
    message: 'The question could not be prepared for document search',
  });
});

test('searches multiple documents and reports the filename used', async () => {
  const secondDocument = {
    documentId: 'document-456', filename: 'leave-policy.docx',
    chunks: [{ chunkId: 'document-456:chunk:0', documentId: 'document-456', chunkIndex: 0, text: 'Employees receive twelve casual leave days.', source: { page: null } }],
  };
  const controller = createChatController({
    getDocuments: () => [storedDocument, secondDocument],
    embedQuery: async () => [0.1, 0.2],
    searchChunks: async () => secondDocument.chunks.map((chunk) => ({
      ...chunk, filename: secondDocument.filename, score: 0.9,
    })),
    assessAnswer: () => ({ grounded: true, coverage: 1 }),
    aiService: { async generateResponse() { return { answer: 'Employees receive twelve casual leave days.' }; } },
  });
  const response = await executeController(controller, { prompt: 'How many casual leave days are there?', documentIds: ['document-123', 'document-456'] });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.grounded, true);
  assert.equal(response.body.sources[0].filename, 'leave-policy.docx');
});

test('uses NLP overview intent to summarize across multiple selected documents', async () => {
  const second = { documentId: 'resume-456', filename: 'ayush-resume.pdf', chunks: [{
    chunkId: 'resume-456:chunk:0', documentId: 'resume-456', chunkIndex: 0,
    text: 'Ayush Chhipa is a full-stack developer.', source: { page: 1 },
  }] };
  let embeddingCalls = 0;
  const controller = createChatController({
    getDocuments: () => [storedDocument, second],
    embedQuery: async () => { embeddingCalls += 1; return [0.1]; },
    assessAnswer: () => ({ grounded: true, coverage: 1 }),
    aiService: {
      async analyzeQuestion() { return { intent: 'overview', standaloneQuestion: 'Summarize the selected documents', searchTerms: [] }; },
      async generateResponse(_prompt, { chunks }) {
        assert.equal(new Set(chunks.map((chunk) => chunk.documentId)).size, 2);
        return { answer: 'The documents cover an employee notice period and Ayush Chhipa.' };
      },
    },
  });
  const response = await executeController(controller, { prompt: 'What are the key points in these documents?', documentIds: ['document-123', 'resume-456'] });
  assert.equal(response.body.grounded, true);
  assert.equal(embeddingCalls, 0);
});

test('uses dynamic NLP search terms and filename evidence for a conversational name question', async () => {
  const resume = { documentId: 'resume-456', filename: 'Ayush_Chhipa_resume.pdf', chunks: [{
    chunkId: 'resume-456:chunk:0', documentId: 'resume-456', chunkIndex: 0,
    text: 'Ayush Chhipa is a full-stack developer working on web applications.', source: { page: 1 },
  }] };
  const controller = createChatController({
    getDocuments: () => [storedDocument, resume], embedQuery: async () => [0.1], searchChunks: async () => [],
    assessAnswer: () => ({ grounded: true, coverage: 1 }),
    aiService: {
      async analyzeQuestion() { return { intent: 'search', standaloneQuestion: 'Who is Ayush Chhipa?', searchTerms: ['Ayush Chhipa', 'full-stack developer'] }; },
      async generateResponse(_prompt, { chunks }) {
        assert.equal(chunks[0].documentId, 'resume-456');
        return { answer: 'Ayush Chhipa is a full-stack developer working on web applications.' };
      },
    },
  });
  const response = await executeController(controller, { prompt: 'ayush chhipa who?', documentIds: ['document-123', 'resume-456'] });
  assert.equal(response.body.grounded, true);
  assert.equal(response.body.sources[0].filename, 'Ayush_Chhipa_resume.pdf');
});

test('maps source cards to the chunks that support answer claims', async () => {
  const chunks = [
    { chunkId: 'document-123:chunk:0', documentId: 'document-123', chunkIndex: 0, text: 'First policy section.', source: { page: null } },
    { chunkId: 'document-123:chunk:1', documentId: 'document-123', chunkIndex: 1, text: 'Second policy section.', source: { page: null } },
    { chunkId: 'document-123:chunk:2', documentId: 'document-123', chunkIndex: 2, text: 'Third policy section.', source: { page: null } },
  ];
  const controller = createChatController({
    getDocuments: () => [{ ...storedDocument, filename: 'sample-hr-policy.docx', chunks }],
    embedQuery: async () => [0.1, 0.2],
    searchChunks: async () => chunks.map((chunk) => ({
      ...chunk, filename: 'sample-hr-policy.docx', score: 0.9,
    })),
    assessAnswer: () => ({ grounded: true, coverage: 1 }),
    aiService: { async generateResponse() { return { answer: 'First policy section. Second policy section. Third policy section.' }; } },
  });
  const response = await executeController(controller, {
    prompt: 'Summarize this document',
    documentIds: ['document-123'],
  });

  assert.equal(response.body.sources.length, 3);
  assert.equal(response.body.sources[0].filename, 'sample-hr-policy.docx');
});

test('does not call the AI for unrelated coding or missing-information questions', async () => {
  let serviceCalls = 0;
  const controller = createChatController({ getDocuments: () => [storedDocument], embedQuery: async () => [0.1], searchChunks: async () => [], aiService: { async generateResponse() { serviceCalls += 1; } } });
  for (const prompt of ['Write a Hello World program in JavaScript.', 'Who is the CEO of Microsoft?']) {
    const response = await executeController(controller, { prompt, documentIds: [storedDocument.documentId] });
    assert.deepEqual(response.body, { success: true, answer: NOT_FOUND_ANSWER, grounded: false, sources: [], results: [] });
  }
  assert.equal(serviceCalls, 0);
});

test('does not call an LLM to classify a greeting with no semantic results', async () => {
  let serviceCalled = false;
  const controller = createChatController({ getDocuments: () => [storedDocument], embedQuery: async () => [0.1], searchChunks: async () => [], aiService: { async generateResponse() { serviceCalled = true; } } });
  const response = await executeController(controller, { prompt: 'Hello', documentIds: [storedDocument.documentId] });
  assert.deepEqual(response.body, { success: true, answer: NOT_FOUND_ANSWER, grounded: false, sources: [], results: [] });
  assert.equal(serviceCalled, false);
});

test('suppresses an answer that fails post-generation grounding validation', async () => {
  const controller = createGroundedController({ assessAnswer: () => ({ grounded: false, coverage: 0.2 }), aiService: { async generateResponse() { return { answer: 'The CEO is Example Person.' }; } } });
  const response = await executeController(controller, { prompt: 'Who is the CEO?', documentIds: [storedDocument.documentId] });
  assert.equal(response.body.answer, UNVERIFIED_ANSWER);
  assert.equal(response.body.grounded, false);
  assert.deepEqual(response.body.sources, []);
});

test('rejects an empty question before invoking the AI service', async () => {
  let serviceCalled = false;
  const controller = createGroundedController({ aiService: { async generateResponse() { serviceCalled = true; } } });
  const response = await executeController(controller, { prompt: '   ', documentIds: [storedDocument.documentId] });
  assert.equal(response.statusCode, 400);
  assert.equal(response.body.code, 'INVALID_QUESTION');
  assert.equal(serviceCalled, false);
});

test('rejects missing and expired document context', async () => {
  const controller = createChatController({ getDocuments: () => [null] });
  const missingId = await executeController(controller, { prompt: 'What is the notice period?' });
  const expiredId = await executeController(controller, { prompt: 'What is the notice period?', documentIds: ['expired-document'] });
  assert.equal(missingId.statusCode, 400);
  assert.equal(missingId.body.code, 'MISSING_DOCUMENT_CONTEXT');
  assert.equal(expiredId.statusCode, 404);
  assert.equal(expiredId.body.code, 'DOCUMENT_NOT_FOUND');
});

test('continues with semantic retrieval when lexical retrieval fails', async () => {
  let generated = false;
  const controller = createGroundedController({
    retrieveLexical: () => { throw new Error('lexical index unavailable'); },
    logger: { warn() {}, debug() {} },
    aiService: {
      async generateResponse() {
        generated = true;
        return { answer: 'The notice period is thirty days.' };
      },
    },
  });

  const response = await executeController(controller, {
    prompt: 'What is the notice period?',
    documentIds: [storedDocument.documentId],
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.grounded, true);
  assert.equal(generated, true);
});

test('returns a safe rate-limit error without provider details', async () => {
  const controller = createGroundedController({ aiService: { async generateResponse() { throw new AiServiceError(AI_ERROR_CODES.RATE_LIMITED, 'sensitive provider detail'); } } });
  const response = await executeController(controller, { prompt: 'What is the notice period?', documentIds: [storedDocument.documentId] });
  assert.equal(response.statusCode, 429);
  assert.deepEqual(response.body, { success: false, code: 'RATE_LIMITED', message: 'The AI service is busy. Please try again shortly' });
});
