import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { createApp } from '../src/app.js';
import {
  clearDocumentRepository,
  getDocument,
} from '../src/services/documentRepository.js';
import {
  processUploadedDocument,
  sanitizeFilename,
} from '../src/services/documentService.js';
import {
  VECTOR_STORE_ERROR_CODES,
  VectorStoreError,
} from '../src/services/vectorStoreService.js';

const FIVE_MEGABYTES = 5 * 1024 * 1024;
const DOCX_MIME =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

let baseUrl;
let server;
let embeddingCalls;
let indexCalls;

async function embedChunksForTest(chunks) {
  embeddingCalls += 1;
  return chunks.map((chunk) => ({
    ...chunk,
    embedding: [chunk.chunkIndex + 0.1, chunk.chunkIndex + 0.2],
  }));
}

async function indexChunksForTest({ chunks, embeddings }) {
  indexCalls += 1;
  assert.equal(chunks.length, embeddings.length);
  return { pointCount: chunks.length, vectorSize: embeddings[0].length };
}

function createTextPdf(text) {
  const escapedText = text
    .replaceAll('\\', '\\\\')
    .replaceAll('(', '\\(')
    .replaceAll(')', '\\)');
  const content = `BT /F1 12 Tf 72 720 Td (${escapedText}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [0];

  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });

  const crossReferenceOffset = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  pdf += offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`)
    .join('');
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n`;
  pdf += `startxref\n${crossReferenceOffset}\n%%EOF\n`;

  return Buffer.from(pdf, 'latin1');
}

async function createTextDocx(paragraphs) {
  const zip = new JSZip();
  const paragraphXml = paragraphs
    .map(
      (paragraph) =>
        `<w:p><w:r><w:t>${paragraph}</w:t></w:r></w:p>`,
    )
    .join('');

  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '</Types>',
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>',
  );
  zip.file(
    'word/document.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      `<w:body>${paragraphXml}<w:sectPr/></w:body></w:document>`,
  );

  return zip.generateAsync({ type: 'nodebuffer' });
}

async function uploadFile(contents, filename, type) {
  const form = new FormData();
  form.append('file', new Blob([contents], { type }), filename);

  return fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    body: form,
  });
}

function createSpreadsheet(bookType) {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Product', 'Revenue'], ['Alpha', 1250], ['Beta', 1750],
  ]), 'Sales');
  return Buffer.from(XLSX.write(workbook, { type: 'buffer', bookType }));
}

before(async () => {
  server = createApp({
    processDocument: (file) => processUploadedDocument(file, {
      embedChunks: embedChunksForTest,
      indexChunks: indexChunksForTest,
    }),
    deleteVectors: async () => ({ deleted: true }),
  }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));

  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

beforeEach(() => {
  clearDocumentRepository();
  embeddingCalls = 0;
  indexCalls = 0;
});

after(async () => {
  const closed = new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });

  server.closeAllConnections();
  await closed;
});

test('extracts, normalizes, chunks, and stores an in-memory PDF', async () => {
  const pdf = createTextPdf('DocuGuard   PDF extraction test');
  const response = await uploadFile(pdf, 'policy.pdf', 'application/pdf');
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  assert.equal(body.document.filename, 'policy.pdf');
  assert.equal(body.document.format, 'pdf');
  assert.equal(body.document.size, pdf.length);
  assert.equal(body.document.pageCount, 1);
  assert.equal(body.document.chunkCount, 1);
  assert.equal(body.document.embeddingsReady, true);
  assert.equal(body.document.vectorsReady, true);
  assert.equal('text' in body.document, false);
  assert.equal('embedding' in body.document, false);

  const storedDocument = getDocument(body.document.documentId);
  assert.match(storedDocument.chunks[0].text, /DocuGuard PDF extraction test/);
  assert.equal(storedDocument.chunks[0].source.page, 1);
  assert.equal('embedding' in storedDocument.chunks[0], false);
  assert.equal(storedDocument.embeddedChunkCount, storedDocument.chunkCount);
  assert.equal(storedDocument.embeddingDimensions, 2);
  assert.equal(storedDocument.indexedChunkCount, storedDocument.chunkCount);
  assert.equal(embeddingCalls, 1);
  assert.equal(indexCalls, 1);
});

test('extracts readable paragraph text from a DOCX document', async () => {
  const docx = await createTextDocx([
    'Employee Leave Policy',
    'Employees receive twelve casual leave days.',
  ]);
  const response = await uploadFile(docx, 'leave-policy.docx', DOCX_MIME);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  assert.equal(body.document.format, 'docx');
  assert.equal(body.document.pageCount, null);
  assert.equal(body.document.embeddingsReady, true);
  assert.equal(body.document.vectorsReady, true);

  const storedDocument = getDocument(body.document.documentId);
  assert.match(storedDocument.chunks[0].text, /Employee Leave Policy/);
  assert.match(storedDocument.chunks[0].text, /twelve casual leave days/);
  assert.equal(storedDocument.chunks[0].source.page, null);
  assert.equal('embedding' in storedDocument.chunks[0], false);
  assert.equal(embeddingCalls, 1);
  assert.equal(indexCalls, 1);
});

test('accepts XLSX, XLS, and XLSM uploads through the existing document endpoint', async () => {
  const types = [
    ['xlsx', 'xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ['xls', 'biff8', 'application/vnd.ms-excel'],
    ['xlsm', 'xlsm', 'application/vnd.ms-excel.sheet.macroEnabled.12'],
  ];
  for (const [extension, bookType, mimeType] of types) {
    const response = await uploadFile(createSpreadsheet(bookType), `sales.${extension}`, mimeType);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.document.format, extension);
    assert.equal(body.document.sheetCount, 1);
    assert.equal(getDocument(body.document.documentId).chunks[0].source.sheetName, 'Sales');
  }
});

test('does not regenerate document embeddings during repository reads', async () => {
  const pdf = createTextPdf('Employees receive twelve casual leave days.');
  const response = await uploadFile(pdf, 'leave.pdf', 'application/pdf');
  const document = (await response.json()).document;

  assert.equal(embeddingCalls, 1);
  const firstRead = getDocument(document.documentId);
  const secondRead = getDocument(document.documentId);
  assert.equal(firstRead.chunks[0].text, secondRead.chunks[0].text);
  assert.equal('embedding' in firstRead.chunks[0], false);
  assert.equal(embeddingCalls, 1);
  assert.equal(indexCalls, 1);
});

test('re-uploading identical content reuses its document and vector identity', async () => {
  const pdf = createTextPdf('Idempotent document content');
  const first = await uploadFile(pdf, 'document.pdf', 'application/pdf');
  const second = await uploadFile(pdf, 'document.pdf', 'application/pdf');
  const firstDocument = (await first.json()).document;
  const secondBody = await second.json();
  const secondDocument = secondBody.document;

  assert.equal(firstDocument.documentId, secondDocument.documentId);
  assert.equal(secondBody.cached, true);
  assert.equal(indexCalls, 1);
  assert.equal(getDocument(firstDocument.documentId).documentId, firstDocument.documentId);
});

test('returns a safe upload error when embedding generation fails and stays healthy', async () => {
  const failingServer = createApp({
    processDocument: (file) => processUploadedDocument(file, {
      embedChunks: async () => {
        throw new Error('sensitive embedding provider detail');
      },
    }),
  }).listen(0, '127.0.0.1');
  await new Promise((resolve) => failingServer.once('listening', resolve));
  const address = failingServer.address();
  const failingBaseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const form = new FormData();
    form.append(
      'file',
      new Blob([createTextPdf('Embedding failure test')], { type: 'application/pdf' }),
      'failure.pdf',
    );
    const response = await fetch(`${failingBaseUrl}/api/documents/upload`, {
      method: 'POST',
      body: form,
    });
    const body = await response.json();

    assert.equal(response.status, 502);
    assert.deepEqual(body, {
      success: false,
      code: 'EMBEDDING_FAILED',
      message: 'Unable to generate document embeddings',
    });
    const health = await fetch(`${failingBaseUrl}/api/health`);
    assert.equal(health.status, 200);
  } finally {
    await new Promise((resolve, reject) => {
      failingServer.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('does not mark or save a document when vector indexing fails', async () => {
  const failingServer = createApp({
    processDocument: (file) => processUploadedDocument(file, {
      embedChunks: embedChunksForTest,
      indexChunks: async () => {
        throw new Error('sensitive Qdrant detail');
      },
    }),
    deleteVectors: async () => ({ deleted: true }),
  }).listen(0, '127.0.0.1');
  await new Promise((resolve) => failingServer.once('listening', resolve));
  const address = failingServer.address();

  try {
    const form = new FormData();
    form.append(
      'file',
      new Blob([createTextPdf('Vector indexing failure test')], { type: 'application/pdf' }),
      'failure.pdf',
    );
    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/documents/upload`,
      { method: 'POST', body: form },
    );

    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), {
      success: false,
      code: 'VECTOR_INDEX_FAILED',
      message: 'Unable to store document vectors',
    });
  } finally {
    await new Promise((resolve, reject) => {
      failingServer.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('rejects a missing file', async () => {
  const response = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    body: new FormData(),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.code, 'MISSING_FILE');
});

test('rejects unsupported files and MIME-extension mismatches', async () => {
  const unsupported = await uploadFile(
    Buffer.from('plain text'),
    'notes.txt',
    'text/plain',
  );
  const mismatched = await uploadFile(
    createTextPdf('test'),
    'fake.docx',
    'application/pdf',
  );

  assert.equal(unsupported.status, 400);
  assert.equal((await unsupported.json()).code, 'UNSUPPORTED_FILE_TYPE');
  assert.equal(mismatched.status, 400);
  assert.equal((await mismatched.json()).code, 'UNSUPPORTED_FILE_TYPE');
});

test('rejects spoofed and corrupted PDF documents safely', async () => {
  const spoofed = await uploadFile(
    Buffer.from('not a real PDF'),
    'fake.pdf',
    'application/pdf',
  );
  const corrupted = await uploadFile(
    Buffer.from('%PDF-1.7\ninvalid PDF structure'),
    'broken.pdf',
    'application/pdf',
  );

  assert.equal(spoofed.status, 400);
  assert.equal((await spoofed.json()).code, 'INVALID_DOCUMENT');
  assert.equal(corrupted.status, 422);
  assert.equal((await corrupted.json()).code, 'PARSE_FAILED');
});

test('rejects a corrupted DOCX document safely', async () => {
  const corruptedDocx = Buffer.concat([
    Buffer.from('PK\u0003\u0004', 'binary'),
    Buffer.from('not a valid Word archive'),
  ]);
  const response = await uploadFile(
    corruptedDocx,
    'broken.docx',
    DOCX_MIME,
  );

  assert.equal(response.status, 422);
  assert.equal((await response.json()).code, 'PARSE_FAILED');
});

test('rejects corrupted Excel containers and Excel MIME-extension mismatches safely', async () => {
  const corrupted = await uploadFile(
    Buffer.concat([Buffer.from('PK\u0003\u0004', 'binary'), Buffer.from('broken workbook')]),
    'broken.xlsx',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  );
  const mismatched = await uploadFile(
    createSpreadsheet('xlsx'),
    'fake.xls',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  );
  assert.equal(corrupted.status, 400);
  assert.equal((await corrupted.json()).code, 'INVALID_DOCUMENT');
  assert.equal(mismatched.status, 400);
  assert.equal((await mismatched.json()).code, 'UNSUPPORTED_FILE_TYPE');
});

test('rejects files larger than the configured 5 MB limit', async () => {
  const oversizedPdf = Buffer.alloc(FIVE_MEGABYTES + 1);
  oversizedPdf.write('%PDF-1.4');

  const response = await uploadFile(
    oversizedPdf,
    'too-large.pdf',
    'application/pdf',
  );

  assert.equal(response.status, 413);
  assert.equal((await response.json()).code, 'FILE_TOO_LARGE');
});

test('rejects a document without meaningful text', async () => {
  const emptyDocx = await createTextDocx(['   ', '\t']);
  const response = await uploadFile(emptyDocx, 'empty.docx', DOCX_MIME);

  assert.equal(response.status, 422);
  assert.equal((await response.json()).code, 'EMPTY_DOCUMENT');
});

test('distinguishes an image-only or unreadable PDF from missing answer context', async () => {
  const response = await uploadFile(
    createTextPdf(''),
    'scanned-document.pdf',
    'application/pdf',
  );
  const body = await response.json();

  assert.equal(response.status, 422);
  assert.deepEqual(body, {
    success: false,
    code: 'SCANNED_PDF',
    message: 'This PDF looks scanned or image-only. Use OCR or save it as a searchable PDF, then upload it again.',
  });
});

test('sanitizes path traversal and unsafe filename characters', () => {
  assert.equal(
    sanitizeFilename('../folder/../../employee<policy>.PDF'),
    'employee-policy-.pdf',
  );
  assert.equal(sanitizeFilename('..\\..\\secret.docx'), 'secret.docx');
});

test('deletes ephemeral document context without exposing a file', async () => {
  const pdf = createTextPdf('Temporary policy content');
  const uploadResponse = await uploadFile(
    pdf,
    'temporary.pdf',
    'application/pdf',
  );
  const document = (await uploadResponse.json()).document;

  const deleteResponse = await fetch(
    `${baseUrl}/api/documents/${document.documentId}`,
    { method: 'DELETE' },
  );

  assert.equal(deleteResponse.status, 204);
  assert.equal(getDocument(document.documentId), null);
});

test('keeps document context and returns a safe error when vector deletion fails', async () => {
  const failingServer = createApp({
    processDocument: (file) => processUploadedDocument(file, {
      embedChunks: embedChunksForTest,
      indexChunks: indexChunksForTest,
    }),
    deleteVectors: async () => {
      throw new VectorStoreError(
        VECTOR_STORE_ERROR_CODES.UNAVAILABLE,
        'private Qdrant detail',
      );
    },
  }).listen(0, '127.0.0.1');
  await new Promise((resolve) => failingServer.once('listening', resolve));
  const address = failingServer.address();
  const failingBaseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const form = new FormData();
    form.append(
      'file',
      new Blob([createTextPdf('Deletion retry content')], { type: 'application/pdf' }),
      'delete-retry.pdf',
    );
    const uploadResponse = await fetch(
      `${failingBaseUrl}/api/documents/upload`,
      { method: 'POST', body: form },
    );
    const document = (await uploadResponse.json()).document;
    const deleteResponse = await fetch(
      `${failingBaseUrl}/api/documents/${document.documentId}`,
      { method: 'DELETE' },
    );

    assert.equal(deleteResponse.status, 502);
    assert.deepEqual(await deleteResponse.json(), {
      success: false,
      code: 'VECTOR_DELETE_FAILED',
      message: 'Unable to remove the document vectors',
    });
    assert.notEqual(getDocument(document.documentId), null);
  } finally {
    await new Promise((resolve, reject) => {
      failingServer.close((error) => (error ? reject(error) : resolve()));
    });
  }
});
