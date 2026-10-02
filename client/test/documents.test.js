import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toFriendlyDocumentError, validateDocument } from '../src/utils/documents.js';

const supported = [
  ['report.pdf', 'application/pdf'],
  ['report.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['report.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['report.xls', 'application/vnd.ms-excel'],
  ['report.xlsm', 'application/vnd.ms-excel.sheet.macroEnabled.12'],
];

test('accepts supported PDF, DOCX, XLSX, XLS, and XLSM extension/MIME pairs', () => {
  for (const [name, type] of supported) {
    assert.equal(validateDocument({ name, type, size: 1024 }), null);
  }
});

test('rejects MIME-extension mismatches and empty spreadsheet files', () => {
  assert.match(validateDocument({ name: 'fake.xlsx', type: 'application/pdf', size: 100 }), /isn't supported/u);
  assert.match(validateDocument({ name: 'empty.xlsm', type: 'application/vnd.ms-excel.sheet.macroEnabled.12', size: 0 }), /readable text/u);
});

test('explains how to fix a scanned or image-only PDF', () => {
  assert.equal(
    toFriendlyDocumentError({ code: 'SCANNED_PDF', message: 'technical fallback' }),
    'This PDF looks scanned or image-only. Use OCR or save it as a searchable PDF, then upload it again.',
  );
});
