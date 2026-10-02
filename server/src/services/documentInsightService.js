import { aiConfig, documentInsightConfig } from '../config/env.js';
import { extractClaimValues } from './answerValidationService.js';
import { generateDocumentInsightBatch, synthesizeDocumentInsights } from './aiService.js';
import { sourceFromChunk } from './sourceMetadata.js';

export const DOCUMENT_INSIGHT_VERSION = '2';
export const DOCUMENT_INSIGHT_ERROR_CODES = Object.freeze({
  INVALID_OUTPUT: 'INVALID_INSIGHT_OUTPUT',
  INVALID_SOURCE: 'INVALID_INSIGHT_SOURCE',
  UNSUPPORTED_VALUE: 'UNSUPPORTED_INSIGHT_VALUE',
});

export class DocumentInsightError extends Error {
  constructor(code, message) { super(message); this.name = 'DocumentInsightError'; this.code = code; }
}

function tokens(text) { return Math.max(1, Math.ceil(String(text || '').length / 4)); }

export function createInsightBatches(chunks, config = documentInsightConfig) {
  const batches = [];
  let batch = []; let tokenCount = 0;
  for (const chunk of chunks) {
    const chunkTokens = chunk.approximateTokens || tokens(chunk.text);
    if (batch.length && (batch.length >= config.maxChunksPerBatch || tokenCount + chunkTokens > config.maxContextTokens)) {
      batches.push(batch); batch = []; tokenCount = 0;
    }
    batch.push(chunk); tokenCount += chunkTokens;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

function sourceFor(chunk) {
  return sourceFromChunk(chunk, {}, 240);
}

function normalize(value) { return String(value || '').toLowerCase().replace(/\s+/g, ' ').trim(); }

function formatAggregate(value, type, example = '') {
  if (!Number.isFinite(value)) return '';
  if (type === 'percentage') return `${Number((value * 100).toFixed(4))}%`;
  const number = Number(value.toFixed(8)).toLocaleString('en-US', { maximumFractionDigits: 8 });
  if (type === 'currency') {
    const symbol = String(example).match(/\p{Sc}/u)?.[0] || '';
    return `${symbol}${number}`;
  }
  return number;
}

function sourcesForSpreadsheetColumn(document, sheetName, columnName) {
  return document.chunks
    .filter((chunk) => (chunk.sheetName || chunk.source?.sheetName) === sheetName)
    .slice(0, 8)
    .map((chunk) => ({
      ...sourceFromChunk(chunk, document, 240),
      columnStart: columnName,
      columnEnd: columnName,
    }));
}

export function generateSpreadsheetInsights(document) {
  const sheets = document.spreadsheet?.sheets || [];
  const firstChunks = sheets.flatMap((sheet) => document.chunks
    .filter((chunk) => (chunk.sheetName || chunk.source?.sheetName) === sheet.name)
    .slice(0, 1));
  const summarySources = firstChunks.map((chunk) => sourceFromChunk(chunk, document, 240));
  const totalRows = sheets.reduce((sum, sheet) => sum + sheet.regions.reduce(
    (sheetSum, region) => sheetSum + region.rows.length, 0,
  ), 0);
  const importantValues = [];
  const importantDates = [];

  for (const sheet of sheets) {
    for (const region of sheet.regions || []) {
      const headers = new Map(region.headers.map((header) => [header.column, header]));
      const columns = new Map();
      for (const row of region.rows || []) {
        for (const cell of row.cells) {
          if (!columns.has(cell.column)) columns.set(cell.column, []);
          columns.get(cell.column).push({ cell, row });
        }
      }
      for (const [column, entries] of columns) {
        const header = headers.get(column);
        if (!header) continue;
        const numericEntries = entries.filter(({ cell }) => ['number', 'currency', 'percentage'].includes(cell.valueType)
          && Number.isFinite(cell.rawValue));
        const detailEntries = numericEntries.filter(({ row, cell }) => {
          const labels = row.cells.map((candidate) => normalize(candidate.displayValue));
          const aggregateLabel = labels.some((label) => ['total', 'grand total', 'subtotal'].includes(label));
          const aggregateFormula = /^=(?:SUM|SUBTOTAL|AGGREGATE|AVERAGE|COUNT|MIN|MAX)\s*\(/iu.test(cell.formula || '');
          return !aggregateLabel && !aggregateFormula;
        });
        const numeric = detailEntries.length ? detailEntries.map(({ cell }) => cell)
          : numericEntries.map(({ cell }) => cell);
        if (numeric.length) {
          const values = numeric.map((cell) => cell.rawValue);
          const type = numeric[0].valueType;
          const total = values.reduce((sum, value) => sum + value, 0);
          const minimum = values.reduce((result, value) => Math.min(result, value), Infinity);
          const maximum = values.reduce((result, value) => Math.max(result, value), -Infinity);
          importantValues.push({
            label: `${sheet.name} — ${header.value}`,
            value: `Total ${formatAggregate(total, type, numeric[0].displayValue)}; average ${formatAggregate(total / values.length, type, numeric[0].displayValue)}`,
            context: `${values.length} values; minimum ${formatAggregate(minimum, type, numeric[0].displayValue)}; maximum ${formatAggregate(maximum, type, numeric[0].displayValue)}`,
            status: 'OK',
            sources: sourcesForSpreadsheetColumn(document, sheet.name, header.columnName),
          });
        }
        const dates = entries.map(({ cell }) => cell).filter((cell) => cell.valueType === 'date' && cell.rawValue)
          .map((cell) => ({ ...cell, time: Date.parse(cell.rawValue) }))
          .filter((cell) => Number.isFinite(cell.time)).sort((a, b) => a.time - b.time);
        if (dates.length) {
          importantDates.push({
            label: `${sheet.name} — ${header.value}`,
            value: dates.length === 1 ? dates[0].displayValue
              : `${dates[0].displayValue} to ${dates.at(-1).displayValue}`,
            context: `${dates.length} date values`,
            status: 'OK',
            sources: sourcesForSpreadsheetColumn(document, sheet.name, header.columnName),
          });
        }
      }
    }
  }

  return {
    version: DOCUMENT_INSIGHT_VERSION,
    documentId: document.documentId,
    documentHash: document.documentId,
    generatedAt: new Date().toISOString(),
    summary: `${document.filename} contains ${sheets.length} worksheet${sheets.length === 1 ? '' : 's'}, ${totalRows} data row${totalRows === 1 ? '' : 's'}, and ${document.spreadsheet.populatedCellCount} populated cells. Sheets: ${sheets.map((sheet) => sheet.name).join(', ')}.`,
    summarySources,
    keyFacts: [
      { label: 'Worksheets', value: String(sheets.length), context: sheets.map((sheet) => sheet.name).join(', '), status: 'OK', sources: summarySources },
      { label: 'Data rows', value: String(totalRows), context: 'Across detected spreadsheet regions', status: 'OK', sources: summarySources },
    ],
    importantDates: importantDates.slice(0, 20),
    importantValues: importantValues.slice(0, 20),
    conditions: [],
    importantSections: sheets.map((sheet) => ({
      title: sheet.name,
      reason: `${sheet.regions.length} region${sheet.regions.length === 1 ? '' : 's'}, ${sheet.rowCount} used rows, ${sheet.columnCount} used columns`,
      sources: document.chunks.filter((chunk) => (chunk.sheetName || chunk.source?.sheetName) === sheet.name)
        .slice(0, 1).map((chunk) => sourceFromChunk(chunk, document, 240)),
    })),
    metadata: {
      model: 'deterministic-spreadsheet-insights',
      chunksProcessed: document.chunks.length,
      batches: 0,
      llmCalls: 0,
      approximateInputTokens: 0,
      outputTokens: 0,
    },
  };
}

function validateAndMap(raw, chunks) {
  const byId = new Map(chunks.map((chunk) => [chunk.chunkId, chunk]));
  const categories = ['keyFacts', 'importantDates', 'importantValues', 'conditions', 'importantSections'];
  if (!raw || typeof raw.summary !== 'string' || !raw.summary.trim()
    || !Array.isArray(raw.summarySourceChunkIds)
    || categories.some((key) => !Array.isArray(raw[key]))) {
    throw new DocumentInsightError(DOCUMENT_INSIGHT_ERROR_CODES.INVALID_OUTPUT, 'The model returned an invalid insight structure');
  }
  const availableIds = (ids) => Array.isArray(ids)
    ? [...new Set(ids.filter((id) => byId.has(id)))] : [];
  const mapSources = (ids) => availableIds(ids).map((id) => sourceFor(byId.get(id)));
  const validateValues = (text, ids) => {
    const normalizeValue = (value) => value.replace(/[.;:]+$/u, '');
    const evidence = new Set(extractClaimValues(ids.map((id) => byId.get(id)?.text || '').join('\n')).map(normalizeValue));
    const unsupported = extractClaimValues(text).map(normalizeValue).filter((value) => !evidence.has(value));
    if (unsupported.length) throw new DocumentInsightError(DOCUMENT_INSIGHT_ERROR_CODES.UNSUPPORTED_VALUE, 'An insight contained an exact value not present in its cited evidence');
  };
  const summaryIds = availableIds(raw.summarySourceChunkIds);
  const summaryFallbackIds = chunks.slice(0, 6).map((chunk) => chunk.chunkId);
  const mapped = { version: DOCUMENT_INSIGHT_VERSION, summary: raw.summary.trim(),
    summarySources: mapSources(summaryIds.length ? summaryIds : summaryFallbackIds) };
  for (const key of categories) {
    mapped[key] = raw[key].flatMap((item) => {
      const sourceIds = availableIds(item.sourceChunkIds);
      // A provider can occasionally return a malformed chunk reference. Omit
      // only that unsupported item instead of failing every valid insight.
      if (!sourceIds.length) return [];
      const text = item.value || item.description || item.reason || '';
      validateValues(text, sourceIds);
      return [{ ...item, sources: mapSources(sourceIds), sourceChunkIds: undefined }];
    });
  }
  return mapped;
}

function deduplicateAndMarkConflicts(insights) {
  const result = { ...insights };
  for (const key of ['keyFacts', 'importantDates', 'importantValues']) {
    const groups = new Map();
    for (const item of insights[key]) {
      const groupKey = normalize(item.label);
      if (!groups.has(groupKey)) groups.set(groupKey, []);
      groups.get(groupKey).push(item);
    }
    result[key] = [...groups.values()].map((items) => {
      const unique = [...new Map(items.map((item) => [normalize(item.value), item])).values()];
      if (unique.length === 1) return { ...unique[0], status: 'OK' };
      return { label: unique[0].label, status: 'CONFLICT', values: unique.map(({ value, sources }) => ({ value, sources })) };
    });
  }
  for (const key of ['conditions', 'importantSections']) {
    const field = key === 'conditions' ? 'description' : 'title';
    result[key] = [...new Map(insights[key].map((item) => [normalize(item[field]), item])).values()];
  }
  return result;
}

export function createDocumentInsightService({ analyzeBatch = generateDocumentInsightBatch,
  synthesize = synthesizeDocumentInsights, config = documentInsightConfig } = {}) {
  return async function generateInsights(document, { signal } = {}) {
    if (!document?.documentId || !Array.isArray(document.chunks) || !document.chunks.length) {
      throw new DocumentInsightError(DOCUMENT_INSIGHT_ERROR_CODES.INVALID_OUTPUT, 'The document has no extracted content to analyze');
    }
    if (document.spreadsheet?.sheets?.length) return generateSpreadsheetInsights(document);
    const documentChunks = document.chunks.map((chunk) => ({ ...chunk, filename: document.filename }));
    const batches = createInsightBatches(documentChunks, config);
    const batchResults = [];
    let inputTokens = 0; let outputTokens = 0;
    for (const batch of batches) {
      inputTokens += batch.reduce((sum, chunk) => sum + (chunk.approximateTokens || tokens(chunk.text)), 0);
      const result = await analyzeBatch(batch, { maxOutputTokens: config.maxOutputTokens, signal });
      batchResults.push(result.data || result);
      outputTokens += result.usage?.output_tokens || 0;
    }
    let raw = batchResults[0];
    if (batchResults.length > 1) {
      const result = await synthesize(batchResults, { maxOutputTokens: config.maxOutputTokens, signal });
      raw = result.data || result;
      outputTokens += result.usage?.output_tokens || 0;
    }
    const insights = deduplicateAndMarkConflicts(validateAndMap(raw, documentChunks));
    return { ...insights, documentId: document.documentId, documentHash: document.documentId,
      generatedAt: new Date().toISOString(), metadata: { model: aiConfig.model, chunksProcessed: document.chunks.length,
        batches: batches.length, llmCalls: batches.length + (batches.length > 1 ? 1 : 0), approximateInputTokens: inputTokens,
        outputTokens } };
  };
}

export const generateDocumentInsights = createDocumentInsightService();
