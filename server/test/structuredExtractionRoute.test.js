import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { clearDocumentRepository, getStructuredExtraction, saveDocument } from '../src/services/documentRepository.js';

const listen = (app) => new Promise((resolve) => { const server = app.listen(0, '127.0.0.1', () => resolve(server)); });

test('POST extract validates access, caches by content hash, and returns controlled responses', async (context) => {
  clearDocumentRepository();
  saveDocument({ documentId: 'hash-a', filename: 'generic.docx', chunks: [{ documentId: 'hash-a', chunkId: 'c1', text: 'Verified content' }] });
  let calls = 0;
  const app = createApp({ extractDocument: async () => { calls += 1; return { documentId: 'hash-a', categories: [], metadata: { llmCalls: 1 } }; } });
  const server = await listen(app); context.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const first = await fetch(`${base}/api/documents/hash-a/extract`, { method: 'POST' });
  const firstBody = await first.json(); assert.equal(first.status, 200); assert.equal(firstBody.cached, false);
  const secondBody = await (await fetch(`${base}/api/documents/hash-a/extract`, { method: 'POST' })).json();
  assert.equal(secondBody.cached, true); assert.equal(calls, 1);
  assert.equal(getStructuredExtraction('hash-a', 'different-hash'), null);
  assert.equal((await fetch(`${base}/api/documents/inaccessible/extract`, { method: 'POST' })).status, 404);
  assert.equal((await fetch(`${base}/api/documents/%20/extract`, { method: 'POST' })).status, 400);
});
