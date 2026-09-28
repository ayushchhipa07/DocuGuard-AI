import { tokenizeForRetrieval } from './questionNormalizer.js';

const VALUE_PATTERN = /(?:[$€£₹]\s*)?-?\d[\d,.]*(?:\s*%|\s*°\s*[CFK]|\s*(?:USD|EUR|GBP|INR))?|\b[A-Z]{1,10}[-/]\d[A-Z0-9.-]*\b/giu;

export function extractClaimValues(text) {
  return [...new Set((String(text || '').match(VALUE_PATTERN) || [])
    .map((value) => value.toLowerCase().replace(/[\s,]/g, '')))];
}

export function validateAnswerValues(answer, chunks) {
  const answerValues = extractClaimValues(answer);
  const evidenceValues = new Set(extractClaimValues(
    (chunks || []).map((chunk) => chunk.text).join('\n'),
  ));
  const unsupportedValues = answerValues.filter((value) => !evidenceValues.has(value));
  return {
    valid: unsupportedValues.length === 0,
    answerValues,
    unsupportedValues,
  };
}

function splitClaims(answer) {
  return String(answer || '').split(/(?<=[.!?])\s+|\n+/u)
    .map((claim) => claim.replace(/^[-*#\s]+/, '').trim())
    .filter(Boolean);
}

function supportScore(claim, chunk) {
  const terms = [...new Set(tokenizeForRetrieval(claim))];
  const chunkTerms = new Set(tokenizeForRetrieval(chunk.text));
  const values = extractClaimValues(claim);
  const chunkValues = new Set(extractClaimValues(chunk.text));
  if (values.some((value) => !chunkValues.has(value))) return 0;
  const termCoverage = terms.length
    ? terms.filter((term) => chunkTerms.has(term)).length / terms.length : 0;
  return termCoverage + (values.length ? 0.35 : 0);
}

export function mapAnswerClaimsToSources(answer, chunks, { minimumScore = 0.45 } = {}) {
  const claims = splitClaims(answer);
  const mappings = claims.map((claim) => {
    const ranked = (chunks || []).map((chunk) => ({ chunk, score: supportScore(claim, chunk) }))
      .filter((entry) => entry.score >= minimumScore)
      .sort((left, right) => right.score - left.score
        || (left.chunk.chunkIndex ?? 0) - (right.chunk.chunkIndex ?? 0));
    const bestScore = ranked[0]?.score || 0;
    return { claim, supported: ranked.length > 0,
      chunkIds: ranked.filter((entry) => entry.score === bestScore)
        .map((entry) => entry.chunk.chunkId), score: bestScore };
  });
  const chunkIds = new Set(mappings.flatMap((mapping) => mapping.chunkIds));
  return {
    claims: mappings,
    complete: mappings.length > 0 && mappings.every((mapping) => mapping.supported),
    supportingChunks: (chunks || []).filter((chunk) => chunkIds.has(chunk.chunkId)),
  };
}

export function assessEvidenceSufficiency(question, chunks) {
  if (!chunks?.length) return { status: 'NO_RELEVANT_EVIDENCE', termCoverage: 0,
    requestedValuesCovered: false };
  const terms = [...new Set(tokenizeForRetrieval(question))];
  const evidenceTerms = new Set(tokenizeForRetrieval(chunks.map((chunk) => chunk.text).join(' ')));
  const termCoverage = terms.length
    ? terms.filter((term) => evidenceTerms.has(term)).length / terms.length : 0;
  const requestedValues = extractClaimValues(question);
  const evidenceValues = new Set(extractClaimValues(chunks.map((chunk) => chunk.text).join(' ')));
  const requestedValuesCovered = requestedValues.every((value) => evidenceValues.has(value));
  return {
    status: requestedValuesCovered && termCoverage >= 0.2
      ? 'SUFFICIENT_EVIDENCE' : 'RELEVANT_BUT_INSUFFICIENT_EVIDENCE',
    termCoverage,
    requestedValues,
    requestedValuesCovered,
    heuristic: true,
  };
}
