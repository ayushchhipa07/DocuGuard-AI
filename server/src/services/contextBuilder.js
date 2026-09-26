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

export function buildLLMContext(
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
    return [];
  }

  const ranked = [...retrievedChunks].sort(
    (left, right) => (
      (right.rerankScore ?? right.score ?? 0)
      - (left.rerankScore ?? left.score ?? 0)
      || (left.chunkIndex ?? 0) - (right.chunkIndex ?? 0)
    ),
  );
  const selected = [];
  const seenChunkIds = new Set();
  const selectedSignatures = [];
  let characterCount = 0;
  let tokenCount = 0;

  for (const chunk of ranked) {
    if (
      selected.length >= maxChunks
      || characterCount >= maxCharacters
      || tokenCount >= maxTokens
    ) break;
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

    const remainingCharacters = Math.min(
      maxCharacters - characterCount,
      (maxTokens - tokenCount) * 4,
    );
    const text = chunk.text.slice(0, remainingCharacters).trim();
    if (!text) continue;

    selected.push({ ...chunk, text, characterCount: text.length });
    seenChunkIds.add(chunk.chunkId);
    selectedSignatures.push(signature);
    characterCount += text.length;
    tokenCount += Math.ceil(text.length / 4);
  }

  return selected;
}
