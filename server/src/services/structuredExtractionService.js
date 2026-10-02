import { aiConfig, structuredExtractionConfig } from '../config/env.js';
import { extractClaimValues } from './answerValidationService.js';
import { extractStructuredDataBatch, synthesizeStructuredExtractions } from './aiService.js';
import { createInsightBatches } from './documentInsightService.js';
import { normalizeQuestion, tokenizeForRetrieval } from './questionNormalizer.js';
import { sourceFromChunk } from './sourceMetadata.js';

export const STRUCTURED_EXTRACTION_VERSION = '2';
export const STRUCTURED_EXTRACTION_ERROR_CODES = Object.freeze({
  EMPTY_DOCUMENT: 'EXTRACTION_EMPTY_DOCUMENT', MALFORMED_OUTPUT: 'EXTRACTION_MALFORMED_OUTPUT',
  SOURCE_MISMATCH: 'EXTRACTION_SOURCE_MISMATCH', UNSUPPORTED_VALUE: 'EXTRACTION_UNSUPPORTED_VALUE',
});

export class StructuredExtractionError extends Error {
  constructor(code, message) { super(message); this.name = 'StructuredExtractionError'; this.code = code; }
}

const FIELD_TYPES = new Set(['string', 'number', 'currency', 'percentage', 'date', 'duration', 'boolean', 'identifier', 'list', 'measurement', 'condition', 'unknown']);
const compact = (value) => String(value || '').replace(/\s+/g, ' ').trim();
const keyFor = (value) => normalizeQuestion(value);
const normalizeExact = (value) => value.replace(/[.;:]+$/u, '');

function spreadsheetChunkFor(document, sheetName, row) {
  return document.chunks.find((chunk) => (
    (chunk.sheetName || chunk.source?.sheetName) === sheetName
    && (chunk.source?.rowStart ?? chunk.rowStart ?? 0) <= row
    && (chunk.source?.rowEnd ?? chunk.rowEnd ?? Infinity) >= row
  )) || document.chunks.find((chunk) => (chunk.sheetName || chunk.source?.sheetName) === sheetName);
}

function spreadsheetCellSource(document, sheetName, cell) {
  const chunk = spreadsheetChunkFor(document, sheetName, cell.row);
  if (!chunk) return null;
  return {
    ...sourceFromChunk(chunk, document),
    sheetName,
    rowStart: cell.row,
    rowEnd: cell.row,
    columnStart: cell.columnName,
    columnEnd: cell.columnName,
    range: cell.address,
    excerpt: `${cell.address}: ${cell.displayValue}`,
  };
}

function spreadsheetFieldType(type) {
  return FIELD_TYPES.has(type) ? type : 'unknown';
}

export function extractSpreadsheetRecords(document, config = structuredExtractionConfig) {
  let emittedRecords = 0;
  let availableRecords = 0;
  const categories = [];

  for (const sheet of document.spreadsheet?.sheets || []) {
    const records = [];
    for (const region of sheet.regions || []) {
      const headers = new Map(region.headers.map((header) => [header.column, header.value]));
      for (const row of region.rows || []) {
        availableRecords += 1;
        if (emittedRecords >= config.maxSpreadsheetRecords) continue;
        const fields = row.cells.flatMap((cell) => {
          const value = compact(cell.displayValue);
          if (!value) return [];
          const source = spreadsheetCellSource(document, sheet.name, cell);
          return [{
            name: headers.get(cell.column) || `Column ${cell.columnName}`,
            type: spreadsheetFieldType(cell.valueType),
            value,
            rawValue: cell.rawValue,
            ...(cell.formula ? { formula: cell.formula } : {}),
            status: 'verified',
            sources: source ? [source] : [],
          }];
        });
        if (fields.length) {
          records.push({ rowNumber: row.row, region: region.range, fields });
          emittedRecords += 1;
        }
      }
    }
    categories.push({ name: sheet.name, fields: [], records });
  }

  return {
    version: STRUCTURED_EXTRACTION_VERSION,
    documentId: document.documentId,
    documentHash: document.documentId,
    generatedAt: new Date().toISOString(),
    categories,
    metadata: {
      model: 'deterministic-spreadsheet-extraction',
      chunksProcessed: document.chunks.length,
      records: emittedRecords,
      availableRecords,
      truncated: emittedRecords < availableRecords,
      batches: 0,
      llmCalls: 0,
      approximateInputTokens: 0,
      approximateOutputTokens: 0,
    },
  };
}

function toSource(chunk) {
  return sourceFromChunk(chunk);
}

function validateValueSupport(value, citedChunks) {
  const evidence = citedChunks.map((chunk) => chunk.text).join('\n');
  const evidenceExact = new Set(extractClaimValues(evidence).map(normalizeExact));
  const unsupportedExact = extractClaimValues(value).map(normalizeExact).filter((item) => !evidenceExact.has(item));
  if (unsupportedExact.length) return false;
  const normalizedValue = normalizeQuestion(value);
  const normalizedEvidence = normalizeQuestion(evidence);
  if (normalizedEvidence.includes(normalizedValue)) return true;
  const terms = tokenizeForRetrieval(value);
  const evidenceTerms = new Set(tokenizeForRetrieval(evidence));
  return terms.length > 0 && terms.filter((term) => evidenceTerms.has(term)).length / terms.length >= 0.75;
}

function validateExtraction(raw, chunks) {
  if (!raw || !Array.isArray(raw.categories)) {
    throw new StructuredExtractionError(STRUCTURED_EXTRACTION_ERROR_CODES.MALFORMED_OUTPUT, 'The extraction response was malformed');
  }
  const byId = new Map(chunks.map((chunk) => [chunk.chunkId, chunk]));
  return raw.categories.map((category) => {
    if (!compact(category?.name) || !Array.isArray(category?.fields)) {
      throw new StructuredExtractionError(STRUCTURED_EXTRACTION_ERROR_CODES.MALFORMED_OUTPUT, 'An extraction category was malformed');
    }
    const fields = category.fields.filter((field) => compact(field?.value)).map((field) => {
      if (!compact(field?.name) || !FIELD_TYPES.has(field?.type) || !Array.isArray(field.sourceChunkIds)
        || !field.sourceChunkIds.length || field.sourceChunkIds.some((id) => !byId.has(id))) {
        throw new StructuredExtractionError(STRUCTURED_EXTRACTION_ERROR_CODES.SOURCE_MISMATCH, 'An extracted field referenced unavailable evidence');
      }
      const citedChunks = [...new Set(field.sourceChunkIds)].map((id) => byId.get(id));
      if (!validateValueSupport(field.value, citedChunks)) {
        throw new StructuredExtractionError(STRUCTURED_EXTRACTION_ERROR_CODES.UNSUPPORTED_VALUE, 'An extracted value was not supported by its cited evidence');
      }
      return { name: compact(field.name), type: field.type, value: compact(field.value), status: 'verified',
        sources: citedChunks.map(toSource) };
    });
    return { name: compact(category.name), fields };
  }).filter((category) => category.fields.length);
}

function mergeSources(items) {
  return [...new Map(items.flatMap((item) => item.sources).map((source) => [`${source.documentId}:${source.chunkId}`, source])).values()];
}

export function normalizeExtraction(categories) {
  const categoryGroups = new Map();
  for (const category of categories) {
    const categoryKey = keyFor(category.name);
    if (!categoryGroups.has(categoryKey)) categoryGroups.set(categoryKey, { name: category.name, fields: [] });
    categoryGroups.get(categoryKey).fields.push(...category.fields);
  }
  return [...categoryGroups.values()].map((category) => {
    const fieldGroups = new Map();
    for (const field of category.fields) {
      const fieldKey = keyFor(field.name);
      if (!fieldGroups.has(fieldKey)) fieldGroups.set(fieldKey, []);
      fieldGroups.get(fieldKey).push(field);
    }
    const fields = [...fieldGroups.values()].map((items) => {
      const values = new Map();
      for (const item of items) {
        const valueKey = keyFor(item.value);
        if (!values.has(valueKey)) values.set(valueKey, []);
        values.get(valueKey).push(item);
      }
      const unique = [...values.values()].map((same) => ({ value: same[0].value,
        type: same[0].type, sources: mergeSources(same) }));
      if (unique.length === 1) return { name: items[0].name, type: unique[0].type,
        value: unique[0].value, status: 'verified', sources: unique[0].sources };
      return { name: items[0].name, type: items[0].type, status: 'conflict', values: unique };
    });
    return { name: category.name, fields };
  });
}

export function createStructuredExtractionService({ extractBatch = extractStructuredDataBatch,
  synthesize = synthesizeStructuredExtractions, config = structuredExtractionConfig } = {}) {
  return async function extractDocument(document, { signal } = {}) {
    if (!document?.documentId || !Array.isArray(document.chunks) || !document.chunks.length
      || !document.chunks.some((chunk) => compact(chunk.text))) {
      throw new StructuredExtractionError(STRUCTURED_EXTRACTION_ERROR_CODES.EMPTY_DOCUMENT, 'The document has no extractable text');
    }
    if (document.spreadsheet?.sheets?.length) {
      return extractSpreadsheetRecords(document, config);
    }
    const batches = createInsightBatches(document.chunks, config);
    const results = []; let inputTokens = 0; let outputTokens = 0;
    for (const batch of batches) {
      inputTokens += batch.reduce((sum, chunk) => sum + (chunk.approximateTokens || Math.ceil(chunk.text.length / 4)), 0);
      const response = await extractBatch(batch, { maxOutputTokens: config.maxOutputTokens, signal });
      results.push(response.data || response); outputTokens += response.usage?.output_tokens || 0;
    }
    let raw = results[0];
    if (results.length > 1) {
      const response = await synthesize(results, { maxOutputTokens: config.maxOutputTokens, signal });
      raw = response.data || response; outputTokens += response.usage?.output_tokens || 0;
    }
    const categories = normalizeExtraction(validateExtraction(raw, document.chunks));
    return { version: STRUCTURED_EXTRACTION_VERSION, documentId: document.documentId,
      documentHash: document.documentId, generatedAt: new Date().toISOString(), categories,
      metadata: { model: aiConfig.model, chunksProcessed: document.chunks.length, batches: batches.length,
        llmCalls: batches.length + (batches.length > 1 ? 1 : 0), approximateInputTokens: inputTokens,
        approximateOutputTokens: outputTokens } };
  };
}

export const extractStructuredDocument = createStructuredExtractionService();
