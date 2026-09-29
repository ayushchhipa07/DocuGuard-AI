import { aiConfig, documentInsightConfig } from '../config/env.js';
import { extractClaimValues } from './answerValidationService.js';
import { generateDocumentInsightBatch, synthesizeDocumentInsights } from './aiService.js';

export const DOCUMENT_INSIGHT_VERSION = '1';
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
  return { documentId: chunk.documentId, chunkId: chunk.chunkId, filename: chunk.filename,
    page: chunk.source?.page ?? null, heading: chunk.heading || null, section: chunk.section || null,
    subsection: chunk.subsection || null, excerpt: String(chunk.text || '').slice(0, 240) };
}

function normalize(value) { return String(value || '').toLowerCase().replace(/\s+/g, ' ').trim(); }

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
