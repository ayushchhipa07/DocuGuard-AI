/* global AbortController, Response */
import assert from 'node:assert/strict';
import { ReadableStream } from 'node:stream/web';
import { test } from 'node:test';
import { TextEncoder } from 'node:util';
import { streamDocumentQuestion } from '../src/services/aiApi.js';
import { updateMessage } from '../src/utils/chatMessages.js';

function streamingResponse(parts) {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part));
      controller.close();
    },
  }), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

test('parses SSE frames split across arbitrary network chunks', async (context) => {
  const originalFetch = globalThis.fetch;
  context.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async () => streamingResponse([
    'data: {"type":"text","con',
    'tent":"Hello "}\n\ndata: {"type":"text","content":"world"}\n',
    '\ndata: {"type":"done","grounded":true,"sources":[]}\n\n',
  ]);
  const events = [];

  await streamDocumentQuestion(
    { prompt: 'Question', documentIds: ['doc-1'], history: [] },
    { onEvent: (event) => events.push(event) },
  );

  assert.deepEqual(events, [
    { type: 'text', content: 'Hello ' },
    { type: 'text', content: 'world' },
    { type: 'done', grounded: true, sources: [] },
  ]);
});

test('surfaces a safe stream error after retaining delivered text events', async (context) => {
  const originalFetch = globalThis.fetch;
  context.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async () => streamingResponse([
    'data: {"type":"text","content":"Partial"}\n\n',
    'data: {"type":"error","code":"STREAM_FAILED","message":"Interrupted"}\n\n',
  ]);
  const events = [];

  await assert.rejects(
    streamDocumentQuestion(
      { prompt: 'Question', documentIds: ['doc-1'], history: [] },
      { onEvent: (event) => events.push(event) },
    ),
    (error) => error.code === 'STREAM_FAILED' && error.message === 'Interrupted',
  );
  assert.deepEqual(events, [{ type: 'text', content: 'Partial' }]);
});

test('progressive updates modify one existing assistant message', () => {
  const original = [
    { id: 'user-1', role: 'user', content: 'Question' },
    { id: 'assistant-1', role: 'assistant', content: '' },
  ];
  const first = updateMessage(original, 'assistant-1', (message) => ({
    ...message, content: message.content + 'Hello ',
  }));
  const second = updateMessage(first, 'assistant-1', (message) => ({
    ...message, content: message.content + 'world',
  }));

  assert.equal(second.length, 2);
  assert.equal(second.filter((message) => message.role === 'assistant').length, 1);
  assert.equal(second[1].content, 'Hello world');
});

test('rejects an interrupted stream without discarding events already delivered', async (context) => {
  const originalFetch = globalThis.fetch;
  context.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async () => streamingResponse([
    'data: {"type":"text","content":"Partial"}\n\n',
  ]);
  const events = [];

  await assert.rejects(
    streamDocumentQuestion(
      { prompt: 'Question', documentIds: ['doc-1'], history: [] },
      { onEvent: (event) => events.push(event) },
    ),
    (error) => error.code === 'STREAM_INCOMPLETE',
  );
  assert.deepEqual(events, [{ type: 'text', content: 'Partial' }]);
});

test('passes AbortController cancellation to fetch', async (context) => {
  const originalFetch = globalThis.fetch;
  context.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => {
      const error = new Error('aborted');
      error.name = 'AbortError';
      reject(error);
    }, { once: true });
  });
  const controller = new AbortController();
  const operation = streamDocumentQuestion(
    { prompt: 'Question', documentIds: ['doc-1'], history: [] },
    { signal: controller.signal },
  );
  controller.abort();

  await assert.rejects(operation, (error) => error.name === 'AbortError');
});
