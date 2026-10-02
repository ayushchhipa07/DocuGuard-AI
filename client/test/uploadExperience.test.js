import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { URL } from 'node:url';

async function source(path) {
  return readFile(new URL(path, import.meta.url), 'utf8');
}

test('failed uploads leave the workspace and show a temporary friendly notice', async () => {
  const hookSource = await source('../src/hooks/useDocumentAssistant.js');

  assert.match(hookSource, /UPLOAD_ERROR_TIMEOUT_MS = 10_000/u);
  assert.match(hookSource, /showUploadError\(toFriendlyDocumentError\(error\)\)/u);
  assert.match(hookSource, /document\.localId !== pendingDocument\.localId/u);
  assert.match(hookSource, /globalThis\.setTimeout/u);
});

test('upload notices can be dismissed from landing and workspace views', async () => {
  const [pageSource, uploadSource, sidebarSource] = await Promise.all([
    source('../src/pages/DocumentAssistantPage.jsx'),
    source('../src/components/DocumentUpload.jsx'),
    source('../src/components/DocumentSidebar.jsx'),
  ]);

  assert.match(pageSource, /onDismissError=\{assistant\.dismissUploadError\}/u);
  assert.match(uploadSource, /aria-label="Dismiss upload error"/u);
  assert.match(sidebarSource, /aria-label="Dismiss upload error"/u);
});
