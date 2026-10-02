import assert from 'node:assert/strict';
import { test } from 'node:test';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { documentConfig } from '../src/config/env.js';
import {
  SPREADSHEET_PARSE_ERROR_CODES,
  SpreadsheetParseError,
  parseExcel,
} from '../src/parsers/excelParser.js';
import { chunkDocument } from '../src/services/documentChunker.js';
import { calculateSpreadsheetAnswer } from '../src/services/spreadsheetCalculationService.js';
import { generateSpreadsheetInsights } from '../src/services/documentInsightService.js';
import { extractSpreadsheetRecords } from '../src/services/structuredExtractionService.js';
import { createDocumentComparisonService } from '../src/services/documentComparisonService.js';
import { identifyUploadedDocument, processUploadedDocument } from '../src/services/documentService.js';
import { retrieveRelevantChunks } from '../src/services/retrievalService.js';
import { rerankHybridCandidates } from '../src/services/rerankingService.js';
import { validateAnswerValues } from '../src/services/answerValidationService.js';
import { createChatController } from '../src/controllers/aiController.js';

const MIMES = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12',
};

function createWorkbook(bookType = 'xlsx', { changed = false } = {}) {
  const workbook = XLSX.utils.book_new();
  const sales = XLSX.utils.aoa_to_sheet([
    ['Month', 'Product', 'Revenue', 'Margin', 'Invoice ID', 'Date', 'Double Revenue'],
    ['January', 'Alpha', changed ? 1250.5 : 1200.5, 0.125, 'INV-001', new Date(Date.UTC(2026, 0, 15)), null],
    ['February', 'Beta', 1800, 0.2, 'INV-002', new Date(Date.UTC(2026, 1, 15)), null],
    [],
    ['Metric', 'Value'],
    ['Headcount', 8],
  ], { cellDates: true });
  sales.C2.z = '$#,##0.00';
  sales.C3.z = '$#,##0.00';
  sales.D2.z = '0.0%';
  sales.D3.z = '0.0%';
  sales.F2.z = 'yyyy-mm-dd';
  sales.F3.z = 'yyyy-mm-dd';
  sales.G2 = { t: 'n', v: (changed ? 1250.5 : 1200.5) * 2, f: 'C2*2', z: '$#,##0.00' };
  sales.G3 = { t: 'n', v: 3600, f: 'C3*2', z: '$#,##0.00' };
  XLSX.utils.book_append_sheet(workbook, sales, 'Monthly Sales');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Employee ID', 'Employee', 'Salary'],
    ['0007', 'Mira', 95000],
    ['0012', 'Dev', 110000],
  ]), 'Employees');
  workbook.Sheets.Employees.C2.z = '$#,##0';
  workbook.Sheets.Employees.C3.z = '$#,##0';
  return Buffer.from(XLSX.write(workbook, { type: 'buffer', bookType }));
}

function toDocument(parsed, documentId = 'spreadsheet-doc', filename = 'sales.xlsx') {
  const chunks = chunkDocument({ documentId, sections: parsed.sections, chunkSize: 900,
    overlap: 100, sourceType: parsed.spreadsheet.format, filename });
  return { documentId, filename, format: parsed.spreadsheet.format, spreadsheet: parsed.spreadsheet, chunks };
}

test('parses XLSX sheets, regions, headers, exact values, dates, percentages, currencies, IDs, and formulas', async () => {
  const parsed = await parseExcel(createWorkbook('xlsx'), { format: 'xlsx' });
  assert.equal(parsed.sheetCount, 2);
  assert.deepEqual(parsed.spreadsheet.sheets.map((sheet) => sheet.name), ['Monthly Sales', 'Employees']);
  const [table, metrics] = parsed.spreadsheet.sheets[0].regions;
  assert.equal(table.range, 'A1:G3');
  assert.deepEqual(table.headers.map((header) => header.value),
    ['Month', 'Product', 'Revenue', 'Margin', 'Invoice ID', 'Date', 'Double Revenue']);
  assert.equal(metrics.range, 'A5:B6');
  const row = table.rows[0];
  assert.equal(row.cells.find((cell) => cell.address === 'C2').valueType, 'currency');
  assert.equal(row.cells.find((cell) => cell.address === 'C2').rawValue, 1200.5);
  assert.equal(row.cells.find((cell) => cell.address === 'D2').displayValue, '12.5%');
  assert.equal(row.cells.find((cell) => cell.address === 'F2').rawValue, '2026-01-15');
  assert.equal(row.cells.find((cell) => cell.address === 'G2').formula, '=C2*2');
  assert.equal(parsed.spreadsheet.sheets[1].regions[0].rows[0].cells[0].displayValue, '0007');
});

test('keeps empty cells positional without inventing values', async () => {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Code', 'Optional', 'Amount'], ['A-01', null, 25],
  ]), 'Sparse');
  const parsed = await parseExcel(Buffer.from(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' })), { format: 'xlsx' });
  const region = parsed.spreadsheet.sheets[0].regions[0];
  assert.equal(region.rows[0].cells.some((cell) => cell.columnName === 'B'), false);
  assert.match(region.text, /B2 \(Optional\): \(empty\)/u);
});

test('parses real XLS and XLSM files as data without exposing or executing VBA', async () => {
  const xls = await parseExcel(createWorkbook('biff8'), { format: 'xls' });
  assert.equal(xls.spreadsheet.format, 'xls');
  assert.equal(xls.spreadsheet.sheets[1].regions[0].rows[1].cells[1].displayValue, 'Dev');

  const xlsmBuffer = createWorkbook('xlsm');
  const zip = await JSZip.loadAsync(xlsmBuffer);
  zip.file('xl/vbaProject.bin', Buffer.from('dummy VBA bytes that are never executed'));
  const macroEnabled = await zip.generateAsync({ type: 'nodebuffer' });
  const xlsm = await parseExcel(macroEnabled, { format: 'xlsm' });
  assert.equal(xlsm.hasMacros, true);
  assert.equal('vbaraw' in xlsm.spreadsheet, false);
  assert.equal(xlsm.spreadsheet.sheets[0].regions[0].rows[0].cells[1].displayValue, 'Alpha');
});

test('rejects malformed, spoofed, oversized, and macro-extension-mismatched workbooks safely', async () => {
  await assert.rejects(() => parseExcel(Buffer.from('PK\u0003\u0004broken'), { format: 'xlsx' }), SpreadsheetParseError);
  await assert.rejects(() => parseExcel(Buffer.from('not an xls'), { format: 'xls' }), SpreadsheetParseError);
  await assert.rejects(
    () => parseExcel(createWorkbook('xlsx'), { format: 'xlsx', config: { ...documentConfig, maxExcelRowsPerSheet: 2 } }),
    (error) => error.code === SPREADSHEET_PARSE_ERROR_CODES.LIMIT_EXCEEDED,
  );

  const zip = await JSZip.loadAsync(createWorkbook('xlsx'));
  zip.file('xl/vbaProject.bin', Buffer.from('macro'));
  const mismatched = await zip.generateAsync({ type: 'nodebuffer' });
  await assert.rejects(
    () => parseExcel(mismatched, { format: 'xlsx' }),
    (error) => error.code === SPREADSHEET_PARSE_ERROR_CODES.INVALID_CONTAINER,
  );
});

test('creates structure-aware spreadsheet chunks with repeated headers and application-owned ranges', async () => {
  const document = toDocument(await parseExcel(createWorkbook('xlsx'), { format: 'xlsx' }));
  const salesChunks = document.chunks.filter((chunk) => chunk.sheetName === 'Monthly Sales');
  assert.ok(salesChunks.length >= 2);
  assert.match(salesChunks[0].text, /Headers: A=Month/u);
  assert.match(salesChunks[0].text, /\(Invoice ID\): INV-001/u);
  assert.equal(salesChunks[0].source.sheetName, 'Monthly Sales');
  assert.equal(salesChunks[0].source.columnStart, 'A');
  assert.equal(salesChunks[0].source.columnEnd, 'G');
  assert.ok(Number.isInteger(salesChunks[0].source.rowStart));
  assert.ok(Number.isInteger(salesChunks[0].source.rowEnd));
});

test('retrieves and reranks exact spreadsheet values while preserving exact-value validation', async () => {
  const document = toDocument(await parseExcel(createWorkbook('xlsx'), { format: 'xlsx' }));
  const lexical = retrieveRelevantChunks({ intent: 'search', standaloneQuestion: 'Find INV-002 in Monthly Sales',
    searchTerms: ['INV-002', 'Monthly Sales'] }, document, { maxChunks: 8, maxCharacters: 20_000 });
  assert.ok(lexical.some((chunk) => chunk.text.includes('INV-002')));
  const target = lexical.find((chunk) => chunk.text.includes('INV-002'));
  const reranked = rerankHybridCandidates({ query: 'INV-002 Monthly Sales', semanticChunks: [{ ...target, score: 0.7 }],
    lexicalChunks: lexical, limit: 4, lexicalThreshold: 0 });
  assert.equal(reranked[0].sheetName, 'Monthly Sales');
  assert.equal(validateAnswerValues('Invoice INV-002 has revenue $1,800.00 in the workbook.', [target]).valid, true);
  assert.equal(validateAnswerValues('Invoice INV-999 has revenue $9,999.00.', [target]).valid, false);
});

test('routes XLSX, XLS, and XLSM through shared normalization, embedding, and indexing', async () => {
  for (const [format, bookType] of [['xlsx', 'xlsx'], ['xls', 'biff8'], ['xlsm', 'xlsm']]) {
    let indexed;
    const buffer = createWorkbook(bookType);
    const result = await processUploadedDocument({ buffer, size: buffer.length,
      originalname: `sales.${format}`, mimetype: MIMES[format] }, {
      embedChunks: async (chunks) => chunks.map((chunk) => ({ ...chunk, embedding: [0.1, 0.2] })),
      indexChunks: async (request) => { indexed = request; return { pointCount: request.chunks.length }; },
    });
    assert.equal(result.format, format);
    assert.equal(result.sheetCount, 2);
    assert.equal(result.embeddingDimensions, 2);
    assert.equal(indexed.metadata.filename, `sales.${format}`);
    assert.ok(indexed.chunks.every((chunk) => chunk.source.sheetName));
  }
});

test('uses workbook content hashes so changed cells invalidate cached document identity', () => {
  const first = createWorkbook('xlsx');
  const changed = createWorkbook('xlsx', { changed: true });
  const originalIdentity = identifyUploadedDocument({ buffer: first, originalname: 'sales.xlsx', mimetype: MIMES.xlsx });
  const changedIdentity = identifyUploadedDocument({ buffer: changed, originalname: 'sales.xlsx', mimetype: MIMES.xlsx });
  assert.notEqual(originalIdentity.documentId, changedIdentity.documentId);
});

test('answers spreadsheet sums, extrema, comparisons, row filters, and cell lookups deterministically', async () => {
  const document = toDocument(await parseExcel(createWorkbook('xlsx'), { format: 'xlsx' }));
  const total = calculateSpreadsheetAnswer('What is the total revenue?', [document]);
  assert.equal(total.calculation.type, 'sum');
  assert.equal(total.calculation.value, 3000.5);
  assert.match(total.answer, /\$3,000\.5/u);
  assert.equal(total.sources[0].sheetName, 'Monthly Sales');

  const highest = calculateSpreadsheetAnswer('Which employee has the highest salary?', [document]);
  assert.equal(highest.calculation.value, 110000);
  assert.match(highest.answer, /Dev/u);

  const comparison = calculateSpreadsheetAnswer('Compare revenue between January and February. What percentage increase occurred?', [document]);
  assert.equal(comparison.calculation.difference, 599.5);
  assert.ok(comparison.calculation.percentageChange > 49);

  const rows = calculateSpreadsheetAnswer('Show the data for March.', [document]);
  assert.equal(rows, null);
  const january = calculateSpreadsheetAnswer('Show the data for January.', [document]);
  assert.match(january.answer, /Alpha/u);

  const cell = calculateSpreadsheetAnswer('What is the value in Employees!C3?', [document]);
  assert.equal(cell.calculation.rawValue, 110000);
  assert.equal(cell.sources[0].range, 'C3');

  const dates = calculateSpreadsheetAnswer('What is the date difference between F2 and F3 in Monthly Sales?', [document]);
  assert.equal(dates.calculation.type, 'date_difference');
  assert.equal(dates.calculation.days, 31);
});

test('answers arbitrary key-value blocks from irregular worksheets without schema-specific rules', async () => {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Basement Seating', 27, 'working pc', 23, 'without pc'],
    ['lounch Room', 5, 'Available seating basement', 4, 3],
    [],
    ['Server', 'Active user Box'],
    ['Sahil server', 9],
    ['Dellserver', 6],
    ['IBM server', 5],
    [],
    ["Requirement's"],
    ['8 Green Vdi user'],
    [],
    ['kayboard', 10],
    ['mouse', 10],
    ['internet wire', 10],
    ['Desktop', 12],
    ["Power cable's", 4],
  ]), 'Sheet1');
  const buffer = Buffer.from(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }));
  const document = toDocument(await parseExcel(buffer, { format: 'xlsx' }), 'irregular-document', 'system.xlsx');

  const desktop = calculateSpreadsheetAnswer('Desktop value?', [document]);
  assert.equal(desktop.calculation.type, 'cell_relationship_lookup');
  assert.equal(desktop.calculation.labelCell, 'A15');
  assert.deepEqual(desktop.calculation.valueCells, ['B15']);
  assert.match(desktop.answer, /\*\*Desktop:\*\* 12/u);

  const desktopQuantity = calculateSpreadsheetAnswer('How many desktops?', [document]);
  assert.equal(desktopQuantity.calculation.type, 'cell_relationship_lookup');
  assert.deepEqual(desktopQuantity.calculation.valueCells, ['B15']);
  assert.match(desktopQuantity.answer, /\*\*Desktop:\*\* 12/u);

  const powerCable = calculateSpreadsheetAnswer("Power cable's which requirement's", [document]);
  assert.equal(powerCable.calculation.labelCell, 'A16');
  assert.deepEqual(powerCable.calculation.valueCells, ['B16']);
  assert.match(powerCable.answer, /\*\*Power cable's:\*\* 4/u);

  const requirements = calculateSpreadsheetAnswer('What are the requirements?', [document]);
  assert.equal(requirements.calculation.labelCell, 'A9');
  assert.deepEqual(requirements.calculation.valueCells, ['A10']);
  assert.match(requirements.answer, /8 Green Vdi user/u);
});

test('answers dynamic multi-period P&L and balance-sheet row lookups', async () => {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Line Item', '2024', '2025'],
    ['Revenue', 1000, 1200],
    ['Net Profit', 100, 150],
    ['Total Assets', 5000, 5500],
  ]), 'Financial Statements');
  const buffer = Buffer.from(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }));
  const document = toDocument(await parseExcel(buffer, { format: 'xlsx' }), 'financial-document', 'financials.xlsx');

  const netProfit = calculateSpreadsheetAnswer('What is net profit for 2025?', [document]);
  assert.equal(netProfit.calculation.type, 'cell_relationship_lookup');
  assert.equal(netProfit.calculation.labelCell, 'A3');
  assert.deepEqual(netProfit.calculation.valueCells, ['C3']);
  assert.match(netProfit.answer, /\*\*Net Profit:\*\* 150/u);

  const totalRevenue = calculateSpreadsheetAnswer('What is total revenue for 2025?', [document]);
  assert.equal(totalRevenue.calculation.type, 'cell_relationship_lookup');
  assert.deepEqual(totalRevenue.calculation.valueCells, ['C2']);
  assert.match(totalRevenue.answer, /\*\*Revenue:\*\* 1200/u);

  const assets = calculateSpreadsheetAnswer('Show total assets values', [document]);
  assert.equal(assets.calculation.type, 'cell_relationship_lookup');
  assert.deepEqual(assets.calculation.valueCells, ['B4', 'C4']);
  assert.match(assets.answer, /\*\*2024:\*\* 5000/u);
  assert.match(assets.answer, /\*\*2025:\*\* 5500/u);
});

test('lists spreadsheet identifier ranges deterministically without post-stream replacement', async () => {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Field', 'Dipanshu Jain', 'Suresh Kumar', 'Asha Roy', 'Dev Shah', 'Mira Patel', 'Ravi Sen', 'Nina Das', 'Omar Ali'],
    ['Tag Name', 'Tag 1', 'Tag 2', 'Tag 3', 'Tag 4', 'Tag 5', 'Tag 6', 'Tag 7', 'Tag 8'],
    ['Device Name', 'pc-01', 'pc-02', 'pc-03', 'pc-04', 'pc-05', 'pc-06', 'pc-07', 'pc-08'],
  ]), 'System Configuration');
  const buffer = Buffer.from(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }));
  const document = toDocument(await parseExcel(buffer, { format: 'xlsx' }), 'tag-document', 'tags.xlsx');

  const result = calculateSpreadsheetAnswer("who is tag 1 to 8 name's with list", [document]);

  assert.equal(result.calculation.type, 'identifier_range_list');
  assert.equal(result.calculation.matches, 8);
  assert.deepEqual(result.calculation.missing, []);
  assert.match(result.answer, /\*\*Tag 1:\*\* Dipanshu Jain/u);
  assert.match(result.answer, /\*\*Tag 8:\*\* Omar Ali/u);
  assert.ok(result.sources.length > 0);
});

test('lists row-oriented identifier ranges using the requested value column', async () => {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Asset Tag', 'Employee Name', 'Device Name'],
    ['Tag 1', 'Asha Roy', 'asha-pc'],
    ['Tag 2', 'Dev Shah', 'dev-pc'],
  ]), 'Assets');
  const buffer = Buffer.from(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }));
  const document = toDocument(await parseExcel(buffer, { format: 'xlsx' }), 'asset-document', 'assets.xlsx');

  const people = calculateSpreadsheetAnswer('List tag 1 to 2 names', [document]);
  const devices = calculateSpreadsheetAnswer('List tag 1 to 2 device names', [document]);

  assert.match(people.answer, /\*\*Tag 1:\*\* Asha Roy/u);
  assert.match(devices.answer, /\*\*Tag 1:\*\* asha-pc/u);
});

test('does not double-count an explicit spreadsheet total row', async () => {
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([
    ['Product', 'Revenue'], ['Alpha', 100], ['Beta', 200], ['Total', 300],
  ]);
  sheet.B4 = { t: 'n', v: 300, f: 'SUM(B2:B3)' };
  XLSX.utils.book_append_sheet(workbook, sheet, 'Sales');
  const parsed = await parseExcel(Buffer.from(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' })), { format: 'xlsx' });
  const document = toDocument(parsed);
  const result = calculateSpreadsheetAnswer('What is the total revenue?', [document]);
  assert.equal(result.calculation.value, 300);
  assert.deepEqual(result.calculation.rows, [{ sheetName: 'Sales', row: 4 }]);
});

test('returns deterministic spreadsheet calculations before embedding or LLM generation', async () => {
  const document = toDocument(await parseExcel(createWorkbook('xlsx'), { format: 'xlsx' }));
  let statusCode;
  let body;
  const response = { status(value) { statusCode = value; return this; }, json(value) { body = value; return value; } };
  const controller = createChatController({
    getDocuments: () => [document],
    aiService: { analyzeQuestion: async () => { throw new Error('LLM must not run'); },
      generateResponse: async () => { throw new Error('LLM must not run'); } },
    embedQuery: async () => { throw new Error('embedding must not run'); },
  });
  await controller({ body: { prompt: 'What is the total revenue?', documentIds: [document.documentId] } }, response,
    (error) => { throw error; });
  assert.equal(statusCode, 200);
  assert.equal(body.grounded, true);
  assert.equal(body.calculation.value, 3000.5);
  assert.equal(body.sources[0].sheetName, 'Monthly Sales');
});

test('uses controlled abstention when requested spreadsheet data is unavailable', async () => {
  const document = toDocument(await parseExcel(createWorkbook('xlsx'), { format: 'xlsx' }));
  let body;
  const response = { status() { return this; }, json(value) { body = value; return value; } };
  const controller = createChatController({
    getDocuments: () => [document],
    aiService: { analyzeQuestion: async (prompt) => ({ intent: 'search', standaloneQuestion: prompt, searchTerms: [] }),
      generateResponse: async () => { throw new Error('LLM must not run without evidence'); } },
    embedQuery: async () => [0.1, 0.2],
    searchChunks: async () => [],
  });
  await controller({ body: { prompt: 'What is the total unicorn budget?', documentIds: [document.documentId] } }, response,
    (error) => { throw error; });
  assert.equal(body.grounded, false);
  assert.deepEqual(body.sources, []);
  assert.match(body.answer, /couldn't find/u);
});

test('produces deterministic spreadsheet insights and row-oriented structured extraction', async () => {
  const document = toDocument(await parseExcel(createWorkbook('xlsx'), { format: 'xlsx' }));
  const insights = generateSpreadsheetInsights(document);
  assert.equal(insights.metadata.llmCalls, 0);
  assert.match(insights.summary, /2 worksheets/u);
  assert.ok(insights.importantValues.some((item) => item.label.includes('Revenue')));
  assert.equal(insights.summarySources[0].sheetName, 'Monthly Sales');

  const extraction = extractSpreadsheetRecords(document);
  assert.equal(extraction.metadata.llmCalls, 0);
  assert.equal(extraction.categories[0].name, 'Monthly Sales');
  assert.equal(extraction.categories[0].records[0].rowNumber, 2);
  assert.equal(extraction.categories[0].records[0].fields.find((field) => field.name === 'Invoice ID').value, 'INV-001');
  assert.equal(extraction.categories[0].records[0].fields[0].sources[0].sheetName, 'Monthly Sales');
});

test('compares spreadsheet sheets, rows, formulas, and cell values without an LLM call', async () => {
  const before = toDocument(await parseExcel(createWorkbook('xlsx'), { format: 'xlsx' }), 'before', 'before.xlsx');
  const after = toDocument(await parseExcel(createWorkbook('xlsx', { changed: true }), { format: 'xlsx' }), 'after', 'after.xlsx');
  let semanticCalls = 0;
  const compare = createDocumentComparisonService({ semanticCompare: async () => { semanticCalls += 1; return { decisions: [] }; } });
  const result = await compare(before, after);
  assert.equal(result.relationship, 'related');
  assert.equal(result.summary.modified, 2);
  assert.equal(result.metadata.llmCalls, 0);
  assert.equal(semanticCalls, 0);
  assert.ok(result.changes.some((change) => change.title === 'Monthly Sales!C2'));
  assert.equal(result.changes[0].before.source.sheetName, 'Monthly Sales');
});

test('aligns two single spreadsheet sheets even when the sheet was renamed', async () => {
  const make = async (name, id) => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['ID', 'Value'], ['A', 1]]), name);
    const parsed = await parseExcel(Buffer.from(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' })), { format: 'xlsx' });
    return toDocument(parsed, id, `${name}.xlsx`);
  };
  const result = await createDocumentComparisonService()(await make('Old Sheet', 'old'), await make('New Sheet', 'new'));
  assert.equal(result.summary.modified, 1);
  assert.equal(result.changes[0].subtype, 'sheet_renamed');
  assert.equal(result.metadata.llmCalls, 0);
});

test('uses a unique leading column to detect inserted spreadsheet rows without shifting every later row', async () => {
  const make = async (rows, id) => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'Data');
    const parsed = await parseExcel(Buffer.from(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' })), { format: 'xlsx' });
    return toDocument(parsed, id, `${id}.xlsx`);
  };
  const before = await make([['ID', 'Value'], ['A', 1], ['B', 2]], 'before-rows');
  const after = await make([['ID', 'Value'], ['X', 9], ['A', 1], ['B', 2]], 'after-rows');
  const result = await createDocumentComparisonService()(before, after);
  assert.equal(result.summary.added, 1);
  assert.equal(result.summary.modified, 0);
  assert.equal(result.changes[0].subtype, 'row_added');
  assert.equal(result.changes[0].after.source.rowStart, 2);
});
