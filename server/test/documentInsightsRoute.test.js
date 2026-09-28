import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { clearDocumentRepository, saveDocument } from '../src/services/documentRepository.js';

async function listen(app) {
  return new Promise((resolve) => { const server = app.listen(0, '127.0.0.1', () => resolve(server)); });
}

test('POST insights checks document availability and reuses the content-hash cache', async (context) => {
  clearDocumentRepository();
  saveDocument({ documentId: 'route-doc', chunks: [{ documentId: 'route-doc', chunkId: 'c1', text: 'Evidence.' }] });
  let calls = 0;
  const app = createApp({ generateInsights: async () => { calls += 1; return { documentId: 'route-doc', summary: 'Evidence summary' }; } });
  const server = await listen(app); context.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const first = await fetch(`${base}/api/documents/route-doc/insights`, { method: 'POST' });
  assert.equal(first.status, 200); assert.equal((await first.json()).cached, false);
  const second = await fetch(`${base}/api/documents/route-doc/insights`, { method: 'POST' });
  assert.equal((await second.json()).cached, true); assert.equal(calls, 1);
  const missing = await fetch(`${base}/api/documents/missing/insights`, { method: 'POST' });
  assert.equal(missing.status, 404);
});
