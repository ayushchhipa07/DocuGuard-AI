import { createHash } from 'node:crypto';
import { aiConfig, documentComparisonConfig } from '../config/env.js';
import { extractClaimValues } from './answerValidationService.js';
import { compareDocumentCandidates } from './aiService.js';
import { normalizeQuestion, tokenizeForRetrieval } from './questionNormalizer.js';

export const DOCUMENT_COMPARISON_VERSION = '1';
export const COMPARISON_ERROR_CODES = Object.freeze({ EMPTY_DOCUMENT: 'COMPARISON_EMPTY_DOCUMENT',
  SAME_DOCUMENT: 'COMPARISON_SAME_DOCUMENT', INVALID_AI_OUTPUT: 'COMPARISON_INVALID_AI_OUTPUT' });
export class DocumentComparisonError extends Error {
  constructor(code, message) { super(message); this.name = 'DocumentComparisonError'; this.code = code; }
}

const numberWords = new Map([['zero','0'],['one','1'],['two','2'],['three','3'],['four','4'],['five','5'],['six','6'],['seven','7'],['eight','8'],['nine','9'],['ten','10'],['eleven','11'],['twelve','12'],['thirteen','13'],['fourteen','14'],['fifteen','15'],['sixteen','16'],['seventeen','17'],['eighteen','18'],['nineteen','19'],['twenty','20'],['thirty','30'],['forty','40'],['fifty','50'],['sixty','60'],['seventy','70'],['eighty','80'],['ninety','90']]);
const compact = (value) => String(value || '').normalize('NFKC').replace(/\s+/g, ' ').trim();
function comparable(value) { return normalizeQuestion(value).split(' ').map((term) => numberWords.get(term) || term).join(' '); }
function terms(value) { return new Set(tokenizeForRetrieval(value)); }
function jaccard(left, right) { const a = terms(left); const b = terms(right); if (!a.size || !b.size) return 0;
  const intersection = [...a].filter((item) => b.has(item)).length; return intersection / new Set([...a, ...b]).size; }
function metadataText(chunk) { return [chunk.heading, chunk.section, chunk.subsection].filter(Boolean).join(' '); }
function alignmentScore(a, b) {
  const headingA = comparable(a.heading || ''); const headingB = comparable(b.heading || '');
  let score = headingA && headingA === headingB ? 0.7 : jaccard(metadataText(a), metadataText(b)) * 0.4;
  if (a.blockType && a.blockType === b.blockType) score += 0.05;
  score += jaccard(a.text, b.text) * 0.45;
  return Math.min(1, score);
}
function source(chunk, document) { return { documentId: document.documentId, chunkId: chunk.chunkId,
  filename: document.filename, page: chunk.source?.page ?? null, heading: chunk.heading || null,
  section: chunk.section || null, subsection: chunk.subsection || null, excerpt: compact(chunk.text).slice(0, 360) }; }
function stableId(aId, bId, aChunk = '', bChunk = '', type = '') {
  return createHash('sha256').update(`${DOCUMENT_COMPARISON_VERSION}:${aId}:${bId}:${aChunk}:${bChunk}:${type}`).digest('hex').slice(0, 20);
}
function exactValues(text) { return extractClaimValues(text).map((item) => item.replace(/[.;:]+$/u, '')); }
function findInternalConflicts(document) {
  const groups = new Map();
  for (const chunk of document.chunks) {
    const key = comparable(metadataText(chunk));
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(chunk);
  }
  return [...groups.values()].flatMap((chunks) => {
    const variants = chunks.map((chunk) => ({ chunk, values: exactValues(chunk.text) })).filter((item) => item.values.length);
    const unique = new Set(variants.map((item) => JSON.stringify(item.values)));
    const comparableStatements = variants.length > 1 && variants.every((item, index) => index === 0
      || jaccard(comparable(variants[0].chunk.text).replace(/\d[\d,./-]*/gu, ' value '),
        comparable(item.chunk.text).replace(/\d[\d,./-]*/gu, ' value ')) >= 0.75);
    return unique.size > 1 && comparableStatements
      ? [{ title: chunks[0].heading || chunks[0].section || 'Conflicting values', variants }] : [];
  });
}
function subtype(before, after) {
  const joined = `${before} ${after}`;
  if (/\p{Sc}|\b(?:USD|EUR|GBP|INR)\b/iu.test(joined)) return 'amount_changed';
  if (/%/u.test(joined)) return 'percentage_changed';
  if (/\b(?:day|days|week|weeks|month|months|year|years|hour|hours)\b/iu.test(joined)) return 'duration_changed';
  if (/\b(?:\d{1,4}[/-]\d{1,4}(?:[/-]\d{1,4})?|\d{1,2}\.\d{1,2}\.\d{2,4})\b/u.test(joined)) return 'date_changed';
  if (/\b(?:version|revision|model|id|reference|invoice|clause)\b/iu.test(joined)) return 'identifier_changed';
  if (/\b(?:kg|km|cm|mm|°c|°f|mb|gb|meter|metre|litre|liter)\b/iu.test(joined)) return 'measurement_changed';
  return exactValues(before).length || exactValues(after).length ? 'value_changed' : 'wording_changed';
}

export function alignDocumentChunks(chunksA, chunksB) {
  const candidates = [];
  for (const a of chunksA) for (const b of chunksB) candidates.push({ a, b, score: alignmentScore(a, b) });
  candidates.sort((x, y) => y.score - x.score || x.a.chunkIndex - y.a.chunkIndex || x.b.chunkIndex - y.b.chunkIndex);
  const usedA = new Set(); const usedB = new Set(); const pairs = [];
  for (const candidate of candidates) {
    if (candidate.score < 0.18 || usedA.has(candidate.a.chunkId) || usedB.has(candidate.b.chunkId)) continue;
    usedA.add(candidate.a.chunkId); usedB.add(candidate.b.chunkId); pairs.push(candidate);
  }
  return { pairs, removed: chunksA.filter((chunk) => !usedA.has(chunk.chunkId)), added: chunksB.filter((chunk) => !usedB.has(chunk.chunkId)),
    deterministicComparisons: candidates.length };
}

export function createDocumentComparisonService({ semanticCompare = compareDocumentCandidates,
  config = documentComparisonConfig } = {}) {
  return async function compareDocuments(documentA, documentB, { signal } = {}) {
    if (documentA?.documentId === documentB?.documentId) throw new DocumentComparisonError(COMPARISON_ERROR_CODES.SAME_DOCUMENT, 'Choose two different documents');
    if (!documentA?.chunks?.length || !documentB?.chunks?.length) throw new DocumentComparisonError(COMPARISON_ERROR_CODES.EMPTY_DOCUMENT, 'Both documents need extractable text');
    const aligned = alignDocumentChunks(documentA.chunks, documentB.chunks);
    const correspondence = aligned.pairs.length / Math.max(documentA.chunks.length, documentB.chunks.length);
    const averageScore = aligned.pairs.reduce((sum, pair) => sum + pair.score, 0) / Math.max(1, aligned.pairs.length);
    if (!aligned.pairs.length || (correspondence < 0.2 && averageScore < 0.3)) {
      return { version: DOCUMENT_COMPARISON_VERSION, relationship: 'unrelated',
        documentA: { documentId: documentA.documentId, filename: documentA.filename }, documentB: { documentId: documentB.documentId, filename: documentB.filename },
        summary: { added: 0, removed: 0, modified: 0, semanticEquivalent: 0, uncertain: 0, conflicts: 0 }, changes: [],
        metadata: { model: aiConfig.model, chunksDocumentA: documentA.chunks.length, chunksDocumentB: documentB.chunks.length,
          deterministicComparisons: aligned.deterministicComparisons, semanticComparisons: 0, llmCalls: 0, approximateInputTokens: 0, approximateOutputTokens: 0 } };
    }
    const changes = []; const ambiguous = []; let semanticTokenBudget = 0;
    for (const conflict of findInternalConflicts(documentB)) changes.push({ type: 'conflict', confidence: 1,
      title: conflict.title, conflictVariants: conflict.variants });
    for (const pair of aligned.pairs) {
      const before = compact(pair.a.text); const after = compact(pair.b.text);
      if (before === after) continue;
      if (comparable(before) === comparable(after)) {
        changes.push({ pair, type: 'semantic_equivalent', subtype: 'wording_changed', confidence: 1 }); continue;
      }
      const beforeValues = exactValues(before); const afterValues = exactValues(after);
      if (JSON.stringify(beforeValues) !== JSON.stringify(afterValues)) {
        changes.push({ pair, type: 'modified', subtype: subtype(before, after), confidence: Math.max(0.7, pair.score) }); continue;
      }
      const pairTokens = Math.ceil((pair.a.text.length + pair.b.text.length) / 4);
      if (ambiguous.length < config.maxSemanticCandidates && semanticTokenBudget + pairTokens <= config.maxContextTokens) {
        ambiguous.push({ pair, candidateId: stableId(documentA.documentId, documentB.documentId, pair.a.chunkId, pair.b.chunkId, 'candidate') });
        semanticTokenBudget += pairTokens;
      } else changes.push({ pair, type: 'uncertain', subtype: 'section_changed', confidence: pair.score });
    }
    let usage = null;
    if (ambiguous.length) {
      const candidates = ambiguous.map(({ candidateId, pair }) => ({ candidateId,
        before: { chunkId: pair.a.chunkId, heading: pair.a.heading || null, text: compact(pair.a.text).slice(0, 1_500) },
        after: { chunkId: pair.b.chunkId, heading: pair.b.heading || null, text: compact(pair.b.text).slice(0, 1_500) } }));
      const response = await semanticCompare(candidates, { maxOutputTokens: config.maxOutputTokens, signal });
      usage = response.usage || null; const decisions = response.data?.decisions || response.decisions;
      const byId = new Map(ambiguous.map((item) => [item.candidateId, item.pair]));
      if (!Array.isArray(decisions) || decisions.length !== ambiguous.length || decisions.some((item) => !byId.has(item.candidateId))) {
        throw new DocumentComparisonError(COMPARISON_ERROR_CODES.INVALID_AI_OUTPUT, 'Semantic comparison returned invalid candidates');
      }
      for (const decision of decisions) changes.push({ pair: byId.get(decision.candidateId), type: decision.type,
        subtype: decision.subtype === 'none' ? undefined : decision.subtype, title: compact(decision.title),
        confidence: Math.max(0, Math.min(1, Number(decision.confidence) || 0)) });
    }
    for (const chunk of aligned.removed) changes.push({ pair: { a: chunk }, type: 'removed', confidence: 1 });
    for (const chunk of aligned.added) changes.push({ pair: { b: chunk }, type: 'added', confidence: 1 });
    const outputChanges = changes.map((change) => ({
      changeId: stableId(documentA.documentId, documentB.documentId, change.pair?.a?.chunkId || change.conflictVariants?.[0]?.chunk.chunkId, change.pair?.b?.chunkId || change.conflictVariants?.[1]?.chunk.chunkId, change.type),
      type: change.type, ...(change.subtype ? { subtype: change.subtype } : {}),
      title: change.title || change.pair.b?.heading || change.pair.a?.heading || change.pair.b?.section || change.pair.a?.section || 'Document content',
      before: change.pair?.a ? { value: compact(change.pair.a.text), source: source(change.pair.a, documentA) } : null,
      after: change.pair?.b ? { value: compact(change.pair.b.text), source: source(change.pair.b, documentB) } : null,
      ...(change.conflictVariants ? { alternatives: change.conflictVariants.map(({ chunk, values }) => ({ value: values.join(', '), source: source(chunk, documentB) })) } : {}),
      confidence: Number(change.confidence.toFixed(2)),
    }));
    const visible = outputChanges.filter((change) => change.type !== 'unchanged');
    const count = (type) => visible.filter((change) => change.type === type).length;
    const approximateInputTokens = ambiguous.reduce((sum, item) => sum + Math.ceil((item.pair.a.text.length + item.pair.b.text.length) / 4), 0);
    return { version: DOCUMENT_COMPARISON_VERSION, relationship: 'related',
      documentA: { documentId: documentA.documentId, filename: documentA.filename }, documentB: { documentId: documentB.documentId, filename: documentB.filename },
      summary: { added: count('added'), removed: count('removed'), modified: count('modified'), semanticEquivalent: count('semantic_equivalent'), uncertain: count('uncertain'), conflicts: count('conflict') },
      changes: visible, metadata: { model: aiConfig.model, chunksDocumentA: documentA.chunks.length, chunksDocumentB: documentB.chunks.length,
        deterministicComparisons: aligned.deterministicComparisons, semanticComparisons: ambiguous.length, llmCalls: ambiguous.length ? 1 : 0,
        approximateInputTokens, approximateOutputTokens: usage?.output_tokens || 0 } };
  };
}

export const compareDocuments = createDocumentComparisonService();
