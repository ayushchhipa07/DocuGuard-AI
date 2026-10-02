import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatSourceLocation } from '../src/utils/documents.js';

test('formats application-owned Excel sheet, row, and column citations', () => {
  const details = formatSourceLocation({
    documentId: 'doc', chunkId: 'chunk-1', filename: 'Sales.xlsx',
    sheetName: 'March Sales', rowStart: 12, rowEnd: 18,
    columnStart: 'A', columnEnd: 'F',
  });
  assert.equal(details, 'Sheet: March Sales · Rows 12–18 · Columns A–F');
});
