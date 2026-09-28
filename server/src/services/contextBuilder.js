import { documentConfig, ragConfig } from '../config/env.js';

function textSignature(text) {
  return String(text).toLowerCase().replace(/\s+/g, ' ').trim();
}

function isNearDuplicate(signature, selectedSignatures) {
  return selectedSignatures.some((selected) => {
    const shorter = signature.length <= selected.length ? signature : selected;
    const longer = signature.length > selected.length ? signature : selected;
    return shorter.length > 80 && longer.includes(shorter)
      && shorter.length / longer.length >= 0.9;
  });
}

export function buildLLMContextWithDiagnostics(
  retrievedChunks,
  {
    maxChunks = Math.min(
      ragConfig.finalContextTopK,
      documentConfig.maxContextChunks,
    ),
    maxCharacters = documentConfig.maxContextCharacters,
    maxTokens = documentConfig.maxContextTokens,
  } = {},
) {
  if (!Array.isArray(retrievedChunks) || retrievedChunks.length === 0) {
    return { chunks: [], diagnostics: { tokenCount: 0, characterCount: 0,
      omitted: [], truncated: false } };
  }

  const ranked = [...retrievedChunks].sort(
    (left, right) => (
      (right.rerankScore ?? right.score ?? 0)
      - (left.rerankScore ?? left.score ?? 0)
      || (left.chunkIndex ?? 0) - (right.chunkIndex ?? 0)
      || String(left.documentId || '').localeCompare(String(right.documentId || ''))
      || String(left.chunkId).localeCompare(String(right.chunkId))
    ),
  );
  const selected = [];
  const seenChunkIds = new Set();
  const selectedSignatures = [];
  let characterCount = 0;
  let tokenCount = 0;
  const omitted = [];

  for (const chunk of ranked) {
    if (selected.length >= maxChunks) {
      omitted.push({ chunkId: chunk.chunkId, reason: 'chunk_limit' });
      continue;
    }
    if (
      !chunk
      || typeof chunk.chunkId !== 'string'
      || seenChunkIds.has(chunk.chunkId)
      || typeof chunk.text !== 'string'
    ) {
      continue;
    }

    const signature = textSignature(chunk.text);
    if (!signature || isNearDuplicate(signature, selectedSignatures)) continue;

    const text = chunk.text.trim();
    const chunkTokens = chunk.approximateTokens || Math.ceil(text.length / 4);
    if (characterCount + text.length > maxCharacters || tokenCount + chunkTokens > maxTokens) {
      omitted.push({ chunkId: chunk.chunkId, reason: 'context_budget',
        characterCount: text.length, approximateTokens: chunkTokens });
      continue;
    }

    selected.push({ ...chunk, text, characterCount: text.length });
    seenChunkIds.add(chunk.chunkId);
    selectedSignatures.push(signature);
    characterCount += text.length;
    tokenCount += chunkTokens;
  }

  return { chunks: selected, diagnostics: { tokenCount, characterCount,
    selectedChunkCount: selected.length, omitted, truncated: false,
    limits: { maxChunks, maxCharacters, maxTokens } } };
}

export function buildLLMContext(retrievedChunks, options) {
  return buildLLMContextWithDiagnostics(retrievedChunks, options).chunks;
}
