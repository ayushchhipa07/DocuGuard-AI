import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

// Keep integration tests offline even when local development credentials exist.
process.env.OPENAI_API_KEY = 'your_api_key_here';
process.env.AI_MODEL = 'placeholder-model';

const { createApp } = await import('../src/app.js');

let baseUrl;
let server;

before(async () => {
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));

  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  const closed = new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });

  server.closeAllConnections();
  await closed;
});

test('GET /api/health reports that the API is running', async () => {
  const response = await fetch(`${baseUrl}/api/health`);

  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^application\/json/);
  assert.match(response.headers.get('x-request-id'), /^[0-9a-f-]{36}$/u);
  assert.deepEqual(await response.json(), {
    success: true,
    message: 'DocuGuard AI API is running',
  });
});

test('POST /api/ai/chat rejects a missing question', async () => {
  const response = await fetch(`${baseUrl}/api/ai/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });

  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), {
    success: false,
    code: 'INVALID_QUESTION',
    message: 'Question is required and must be a non-empty string',
  });
});

test('POST /api/ai/chat rejects questions longer than 4,000 characters', async () => {
  const response = await fetch(`${baseUrl}/api/ai/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      prompt: 'a'.repeat(4_001),
      documentId: 'document-id',
    }),
  });

  assert.equal(response.status, 413);
  assert.equal((await response.json()).code, 'QUESTION_TOO_LARGE');
});

test('POST /api/ai/chat rejects missing document context', async () => {
  const response = await fetch(`${baseUrl}/api/ai/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'Summarize the document' }),
  });

  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, 'MISSING_DOCUMENT_CONTEXT');
});

test('malformed JSON returns a safe client error', async () => {
  const response = await fetch(`${baseUrl}/api/ai/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{not-valid-json',
  });

  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), {
    success: false,
    code: 'INVALID_JSON',
    message: 'Request body contains invalid JSON',
  });
});

test('unknown API routes return a consistent JSON 404 response', async () => {
  const response = await fetch(`${baseUrl}/api/does-not-exist`);

  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), {
    success: false,
    code: 'ROUTE_NOT_FOUND',
    message: 'API route not found',
  });
});
