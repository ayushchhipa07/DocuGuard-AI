import { ragConfig } from '../config/env.js';

export function buildRetrievalQuery(question, conversationHistory = []) {
  const recentContext = conversationHistory
    .slice(-4)
    .map((message) => `${message.role}: ${message.content}`)
    .join('\n')
    .slice(-1_500);

  return recentContext
    ? `${recentContext}\nuser: ${question}`
    : question;
}

export function rerankHybridCandidates({
  semanticChunks = [],
  lexicalChunks = [],
  limit = ragConfig.rerankTopK,
  lexicalThreshold = ragConfig.lexicalThreshold,
  enabled = ragConfig.rerankEnabled,
}) {
  const candidates = new Map();

  for (const chunk of semanticChunks) {
    candidates.set(chunk.chunkId, {
      ...chunk,
      semanticScore: chunk.score,
      lexicalScore: 0,
      retrievalType: 'semantic',
    });
  }

  for (const chunk of lexicalChunks) {
    const lexicalScore = Number.isFinite(chunk.relevanceScore)
      ? chunk.relevanceScore
      : 0;
    const existing = candidates.get(chunk.chunkId);

    if (existing) {
      existing.lexicalScore = Math.max(existing.lexicalScore, lexicalScore);
      existing.retrievalType = 'hybrid';
    } else if (lexicalScore >= lexicalThreshold) {
      candidates.set(chunk.chunkId, {
        ...chunk,
        score: 0,
        semanticScore: 0,
        lexicalScore,
        retrievalType: 'lexical',
      });
    }
  }

  return [...candidates.values()]
    .map((chunk) => ({
      ...chunk,
      rerankScore: enabled
        ? chunk.semanticScore * 0.8 + chunk.lexicalScore * 0.2
        : Math.max(chunk.semanticScore, chunk.lexicalScore),
    }))
    .sort((left, right) => (
      right.rerankScore - left.rerankScore
      || right.semanticScore - left.semanticScore
      || left.chunkIndex - right.chunkIndex
    ))
    .slice(0, limit);
}
