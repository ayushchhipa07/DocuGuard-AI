import { ragConfig } from '../config/env.js';
import {
  extractLexicalFeatures,
  tokenizeForRetrieval,
} from './questionNormalizer.js';

function candidateKey(candidate) {
  return candidate.documentId
    ? `${candidate.documentId}:${candidate.chunkId}`
    : candidate.chunkId;
}

function coverage(terms, text) {
  if (terms.length === 0) return 0;
  const available = new Set(tokenizeForRetrieval(text));
  return terms.filter((term) => available.has(term)).length / terms.length;
}

function exactCoverage(values, text) {
  if (values.length === 0) return 0;
  const normalizedText = String(text || '').normalize('NFKC').toLocaleLowerCase('en');
  return values.filter((value) => normalizedText.includes(value)).length / values.length;
}

function calculateQuerySignals(query, chunk) {
  const features = extractLexicalFeatures(query);
  const metadata = [chunk.heading, chunk.section, chunk.subsection,
    chunk.sheetName || chunk.source?.sheetName,
    ...(Array.isArray(chunk.headers) ? chunk.headers.map((header) => (
      typeof header === 'string' ? header : header?.value
    )) : [])]
    .filter(Boolean)
    .join(' ');
  const exactValues = [...features.quotedPhrases, ...features.exactCandidates];

  return {
    queryCoverageScore: coverage(features.terms, chunk.text),
    exactMatchScore: exactCoverage(exactValues, chunk.text),
    metadataMatchScore: coverage(features.terms, metadata),
  };
}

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

export function normalizeResultScores(candidates, field) {
  const scores = candidates
    .map((candidate) => candidate[field])
    .filter(Number.isFinite);
  if (scores.length === 0) return new Map();

  const minimum = Math.min(...scores);
  const maximum = Math.max(...scores);
  return new Map(candidates.map((candidate) => {
    const score = Number.isFinite(candidate[field]) ? candidate[field] : 0;
    const normalized = maximum === minimum
      ? Math.max(0, Math.min(1, score))
      : (score - minimum) / (maximum - minimum);
    return [candidateKey(candidate), normalized];
  }));
}

export function rerankHybridCandidates({
  semanticChunks = [],
  lexicalChunks = [],
  limit = ragConfig.rerankTopK,
  lexicalThreshold = ragConfig.lexicalThreshold,
  enabled = ragConfig.rerankEnabled,
  semanticWeight = ragConfig.semanticWeight,
  lexicalWeight = ragConfig.lexicalWeight,
  query = '',
  hybridWeight = ragConfig.rerankHybridWeight,
  coverageWeight = ragConfig.rerankCoverageWeight,
  exactWeight = ragConfig.rerankExactWeight,
  metadataWeight = ragConfig.rerankMetadataWeight,
}) {
  const candidates = new Map();

  for (const chunk of semanticChunks) {
    candidates.set(candidateKey(chunk), {
      ...chunk,
      semanticScore: chunk.score,
      lexicalScore: 0,
      retrievalType: 'semantic',
      matchedBy: ['semantic'],
    });
  }

  for (const chunk of lexicalChunks) {
    const lexicalScore = Number.isFinite(chunk.lexicalScore)
      ? chunk.lexicalScore
      : Number.isFinite(chunk.relevanceScore)
        ? chunk.relevanceScore
      : 0;
    const key = candidateKey(chunk);
    const existing = candidates.get(key);

    if (existing) {
      existing.lexicalScore = Math.max(existing.lexicalScore, lexicalScore);
      existing.retrievalType = 'hybrid';
      existing.matchedBy = ['semantic', 'lexical'];
    } else if (lexicalScore >= lexicalThreshold) {
      candidates.set(key, {
        ...chunk,
        score: 0,
        semanticScore: 0,
        lexicalScore,
        retrievalType: 'lexical',
        matchedBy: ['lexical'],
      });
    }
  }

  const merged = [...candidates.values()];
  const normalizedSemanticScores = normalizeResultScores(merged, 'semanticScore');
  const normalizedLexicalScores = normalizeResultScores(merged, 'lexicalScore');

  return merged
    .map((chunk) => ({
      ...chunk,
      normalizedSemanticScore: normalizedSemanticScores.get(candidateKey(chunk)) || 0,
      normalizedLexicalScore: normalizedLexicalScores.get(candidateKey(chunk)) || 0,
      hybridScore: semanticWeight
        * (normalizedSemanticScores.get(candidateKey(chunk)) || 0)
        + lexicalWeight * (normalizedLexicalScores.get(candidateKey(chunk)) || 0),
    }))
    .map((chunk) => ({
      ...chunk,
      ...calculateQuerySignals(query, chunk),
    }))
    .map((chunk) => ({
      ...chunk,
      rerankScore: enabled
        ? hybridWeight * chunk.hybridScore
          + coverageWeight * chunk.queryCoverageScore
          + exactWeight * chunk.exactMatchScore
          + metadataWeight * chunk.metadataMatchScore
        : chunk.hybridScore,
    }))
    .sort((left, right) => (
      right.rerankScore - left.rerankScore
      || right.semanticScore - left.semanticScore
      || left.chunkIndex - right.chunkIndex
      || String(left.documentId || '').localeCompare(String(right.documentId || ''))
      || String(left.chunkId).localeCompare(String(right.chunkId))
    ))
    .slice(0, limit);
}
