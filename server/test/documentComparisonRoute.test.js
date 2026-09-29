import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { clearDocumentRepository, saveDocument } from '../src/services/documentRepository.js';
const listen = (app) => new Promise((resolve) => { const server = app.listen(0,'127.0.0.1',() => resolve(server)); });

test('POST compare validates input, access, direction, and reuses directional cache', async (context) => {
  clearDocumentRepository();
  saveDocument({ documentId: 'a', filename: 'a.pdf', chunks: [{ chunkId: 'a1', text: 'A' }] });
  saveDocument({ documentId: 'b', filename: 'b.pdf', chunks: [{ chunkId: 'b1', text: 'B' }] });
  let calls = 0;
  const app = createApp({ compareDocuments: async (a,b) => { calls += 1; return { relationship: 'related', documentA: { documentId: a.documentId }, documentB: { documentId: b.documentId }, summary: {}, changes: [], metadata: {} }; } });
  const server = await listen(app); context.after(() => server.close()); const base = `http://127.0.0.1:${server.address().port}`;
  const post = (body) => fetch(`${base}/api/documents/compare`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post({ documentAId: 'a', documentBId: 'b' })).status, 200);
  assert.equal((await (await post({ documentAId: 'a', documentBId: 'b' })).json()).cached, true);
  assert.equal((await (await post({ documentAId: 'b', documentBId: 'a' })).json()).cached, false); assert.equal(calls, 2);
  assert.equal((await post({ documentAId: 'a', documentBId: 'a' })).status, 400);
  assert.equal((await post({ documentAId: 'a', documentBId: 'missing' })).status, 404);
  assert.equal((await post({ documentAId: 'a' })).status, 400);
});
