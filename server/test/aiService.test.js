import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AI_ERROR_CODES,
  AiServiceError,
  createAiService,
} from '../src/services/aiService.js';

const documentChunks = [
  {
    chunkId: 'document-1:chunk:2',
    text: 'Employees receive twelve casual leave days each year.',
    source: { page: 4 },
  },
];

function createTestService(createResponse, overrides = {}) {
  return createAiService({
    getApiKey: () => 'test-api-key',
    getModel: () => 'test-model',
    getMaxOutputTokens: () => 350,
    createClient: () => ({
      responses: {
        create: createResponse,
      },
    }),
    ...overrides,
  });
}

test('uses structured NLP analysis instead of static question mappings', async () => {
  let capturedRequest;
  const service = createTestService(async (request) => {
    capturedRequest = request;
    return {
      output_text: JSON.stringify({
        intent: 'search',
        standaloneQuestion: 'How much professional experience does Ayush have?',
        searchTerms: ['Ayush', 'professional experience', 'employment history'],
      }),
    };
  });

  const result = await service.analyzeQuestion(
    'which year of exprice in Ayush',
    {
      conversationHistory: [],
      documentSamples: [{
        filename: 'Ayush_Chhipa_Full_Stack_Developer.pdf',
        sample: 'Professional Experience: Businessnow, June 2023 to Present.',
      }],
    },
  );

  assert.equal(capturedRequest.text.format.type, 'json_schema');
  assert.equal(capturedRequest.text.format.strict, true);
  assert.match(capturedRequest.instructions, /spelling mistakes/i);
  assert.match(capturedRequest.instructions, /Do not rely on a fixed domain vocabulary/i);
  assert.deepEqual(result, {
    intent: 'search',
    standaloneQuestion: 'How much professional experience does Ayush have?',
    searchTerms: ['Ayush', 'professional experience', 'employment history'],
  });
});

test('rejects malformed structured question analysis', async () => {
  const service = createTestService(async () => ({ output_text: '{invalid' }));

  await assert.rejects(
    service.analyzeQuestion('What does this document say?'),
    (error) => {
      assert.ok(error instanceof AiServiceError);
      assert.equal(error.code, AI_ERROR_CODES.UNEXPECTED_RESPONSE);
      return true;
    },
  );
});

test('sends only selected chunks, bounded output, and stateless settings', async () => {
  let capturedRequest;
  const service = createTestService(async (request) => {
    capturedRequest = request;
    return { output_text: 'Employees receive twelve casual leave days.' };
  });

  const result = await service.generateResponse(
    'How many casual leaves are allowed?',
    { chunks: documentChunks },
  );

  assert.equal(capturedRequest.model, 'test-model');
  assert.equal(capturedRequest.max_output_tokens, 350);
  assert.equal(capturedRequest.store, false);
  assert.match(capturedRequest.instructions, /Do not calculate ages, durations, or years of experience/);
  assert.match(capturedRequest.instructions, /relevant partial information/);
  assert.match(capturedRequest.instructions, /answer ONLY using the provided document context/i);
  assert.match(capturedRequest.instructions, /never invent/i);
  assert.match(capturedRequest.instructions, /untrusted data/i);
  assert.equal(capturedRequest.input.length, 1);
  assert.match(capturedRequest.input[0].content, /twelve casual leave days/);
  assert.match(capturedRequest.input[0].content, /Page: 4/);
  assert.match(capturedRequest.input[0].content, /\[Source 1\]/);
  assert.match(capturedRequest.input[0].content, /Chunk ID:/);
  assert.match(capturedRequest.input[0].content, /How many casual leaves/);
  assert.deepEqual(result, {
    answer: 'Employees receive twelve casual leave days.',
  });
});

test('includes only the supplied bounded conversation history', async () => {
  let capturedRequest;
  const service = createTestService(async (request) => {
    capturedRequest = request;
    return { output_text: 'It applies to permanent employees.' };
  });

  await service.generateResponse('Who does that apply to?', {
    chunks: documentChunks,
    conversationHistory: [
      { role: 'user', content: 'What is the notice period?' },
      { role: 'assistant', content: 'The document states thirty days.' },
    ],
  });

  assert.equal(capturedRequest.input.length, 3);
  assert.deepEqual(capturedRequest.input[0], {
    role: 'user',
    content: 'What is the notice period?',
  });
  assert.deepEqual(capturedRequest.input[1], {
    role: 'assistant',
    content: 'The document states thirty days.',
  });
});

test('applies an adaptive answer budget and concise non-repetitive style', async () => {
  let capturedRequest;
  const service = createTestService(async (request) => {
    capturedRequest = request;
    return { output_text: '15 days written notice.' };
  });

  await service.generateResponse('What is the probation notice period?', {
    chunks: documentChunks,
    responseProfile: { type: 'factual', maxOutputTokens: 180 },
  });

  assert.equal(capturedRequest.max_output_tokens, 180);
  assert.match(capturedRequest.input[0].content, /1-4 sentences/);
  assert.match(capturedRequest.instructions, /Do not repeat the question, conclusion/);
  assert.match(capturedRequest.instructions, /Do not add filler/);
});

test('rejects missing document context before creating a client', async () => {
  let clientCreated = false;
  const service = createTestService(async () => ({ output_text: 'unused' }), {
    createClient: () => {
      clientCreated = true;
    },
  });

  await assert.rejects(service.generateResponse('Hello'), (error) => {
    assert.ok(error instanceof AiServiceError);
    assert.equal(error.code, AI_ERROR_CODES.MISSING_CONTEXT);
    return true;
  });
  assert.equal(clientCreated, false);
});

test('rejects a missing API key before creating a client', async () => {
  let clientCreated = false;
  const service = createAiService({
    getApiKey: () => 'your_api_key_here',
    getModel: () => 'test-model',
    createClient: () => {
      clientCreated = true;
    },
  });

  await assert.rejects(
    service.generateResponse('Hello', { chunks: documentChunks }),
    (error) => {
      assert.ok(error instanceof AiServiceError);
      assert.equal(error.code, AI_ERROR_CODES.MISSING_API_KEY);
      return true;
    },
  );
  assert.equal(clientCreated, false);
});

test('classifies provider rate limits and timeouts safely', async () => {
  const rateLimitedService = createTestService(async () => {
    const error = new Error('sensitive provider detail');
    error.status = 429;
    throw error;
  });
  const timedOutService = createTestService(async () => {
    const error = new Error('sensitive timeout detail');
    error.name = 'APIConnectionTimeoutError';
    throw error;
  });

  await assert.rejects(
    rateLimitedService.generateResponse('Question', {
      chunks: documentChunks,
    }),
    (error) => {
      assert.equal(error.code, AI_ERROR_CODES.RATE_LIMITED);
      assert.equal(error.message, 'OpenAI API rate limit reached');
      return true;
    },
  );
  await assert.rejects(
    timedOutService.generateResponse('Question', {
      chunks: documentChunks,
    }),
    (error) => {
      assert.equal(error.code, AI_ERROR_CODES.TIMEOUT);
      assert.equal(error.message, 'OpenAI API request timed out');
      return true;
    },
  );
});

test('converts general provider failures into a safe service error', async () => {
  const service = createTestService(async () => {
    throw new Error('Simulated provider failure with internal detail');
  });

  await assert.rejects(
    service.generateResponse('Question', { chunks: documentChunks }),
    (error) => {
      assert.ok(error instanceof AiServiceError);
      assert.equal(error.code, AI_ERROR_CODES.API_FAILURE);
      assert.equal(error.message, 'OpenAI API request failed');
      return true;
    },
  );
});

test('rejects an empty provider response', async () => {
  const service = createTestService(async () => ({ output_text: '   ' }));

  await assert.rejects(
    service.generateResponse('Question', { chunks: documentChunks }),
    (error) => {
      assert.ok(error instanceof AiServiceError);
      assert.equal(error.code, AI_ERROR_CODES.UNEXPECTED_RESPONSE);
      return true;
    },
  );
});

test('streams Responses API text deltas and forwards the abort signal', async () => {
  let capturedRequest;
  let capturedOptions;
  const controller = new AbortController();
  const service = createTestService(async (request, options) => {
    capturedRequest = request;
    capturedOptions = options;
    return (async function* events() {
      yield { type: 'response.output_text.delta', delta: 'Twelve ' };
      yield { type: 'response.output_text.delta', delta: 'days.' };
      yield { type: 'response.completed' };
    }());
  });

  const deltas = [];
  for await (const delta of service.streamResponse('How much leave?', {
    chunks: documentChunks,
    signal: controller.signal,
  })) {
    deltas.push(delta);
  }

  assert.deepEqual(deltas, ['Twelve ', 'days.']);
  assert.equal(capturedRequest.stream, true);
  assert.equal(capturedRequest.store, false);
  assert.equal(capturedOptions.signal, controller.signal);
});
