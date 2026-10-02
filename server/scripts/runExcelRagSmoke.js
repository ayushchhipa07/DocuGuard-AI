import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { processUploadedDocument } from '../src/services/documentService.js';
import { generateEmbedding } from '../src/services/embeddingService.js';
import { calculateSpreadsheetAnswer } from '../src/services/spreadsheetCalculationService.js';
import { deleteDocumentVectors, searchRelevantChunks } from '../src/services/vectorStoreService.js';

const workbook = XLSX.utils.book_new();
const worksheet = XLSX.utils.aoa_to_sheet([
  ['Month', 'Product', 'Revenue', 'Invoice ID'],
  ['January', 'Alpha', 1250, 'INV-9001'],
  ['February', 'Beta', 1750, 'INV-9002'],
]);
worksheet.C2.z = '$#,##0';
worksheet.C3.z = '$#,##0';
XLSX.utils.book_append_sheet(workbook, worksheet, 'Sales');
const buffer = Buffer.from(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }));
let document;

try {
  document = await processUploadedDocument({
    buffer,
    size: buffer.length,
    originalname: 'excel-rag-smoke.xlsx',
    mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const queryVector = await generateEmbedding('INV-9002 February revenue');
  const results = await searchRelevantChunks({
    queryVector,
    documentIds: [document.documentId],
    topK: 4,
    scoreThreshold: -1,
  });
  assert.ok(results.some((chunk) => chunk.text.includes('INV-9002')));
  assert.equal(results[0].source.sheetName, 'Sales');
  const calculation = calculateSpreadsheetAnswer('What is the total revenue?', [document]);
  assert.equal(calculation.calculation.value, 3000);
  process.stdout.write(`${JSON.stringify({
    status: 'PASS',
    format: document.format,
    sheets: document.sheetCount,
    chunks: document.chunkCount,
    indexedChunks: document.indexedChunkCount,
    retrievedChunks: results.length,
    topSource: {
      sheetName: results[0].source.sheetName,
      rowStart: results[0].source.rowStart,
      rowEnd: results[0].source.rowEnd,
    },
    deterministicTotal: calculation.calculation.value,
  }, null, 2)}\n`);
} finally {
  if (document?.documentId) await deleteDocumentVectors(document.documentId).catch(() => undefined);
}
