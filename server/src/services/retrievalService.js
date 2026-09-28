import { documentConfig } from '../config/env.js';
import {
  normalizeQuestion,
  extractLexicalFeatures,
  tokenizeForRetrieval,
} from './questionNormalizer.js';

function scoreChunk(features, chunk, documentTerms = new Set()) {
  const { terms, quotedPhrases, exactCandidates } = features;
  const chunkTerms = new Set(tokenizeForRetrieval(chunk.text));
  const searchableTerms = new Set([...chunkTerms, ...documentTerms]);
  const normalizedChunk = normalizeQuestion(chunk.text);

  const matchedTerms = terms.filter((term) => searchableTerms.has(term));
  let phraseMatches = 0;

  for (let index = 0; index < terms.length - 1; index += 1) {
    if (normalizedChunk.includes(`${terms[index]} ${terms[index + 1]}`)) {
      phraseMatches += 1;
    }
  }

  const normalizedExactText = String(chunk.text).normalize('NFKC').toLocaleLowerCase('en');
  const matchedPhrases = quotedPhrases.filter((phrase) => (
    normalizedExactText.includes(phrase)
  ));
  const matchedExactValues = exactCandidates.filter((candidate) => (
    normalizedExactText.includes(candidate)
  ));
  const termCoverage = terms.length === 0 ? 0 : matchedTerms.length / terms.length;
  const phraseCoverage = quotedPhrases.length === 0
    ? 0
    : matchedPhrases.length / quotedPhrases.length;
  const exactCoverage = exactCandidates.length === 0
    ? 0
    : matchedExactValues.length / exactCandidates.length;
  const lexicalScore = Math.min(
    1,
    termCoverage * 0.65 + Math.min(phraseMatches * 0.08, 0.16)
      + phraseCoverage * 0.1 + exactCoverage * 0.25,
  );

  return {
    matchedTerms,
    matchedPhrases,
    matchedExactValues,
    lexicalScore,
    relevanceScore: lexicalScore,
    rankingScore: lexicalScore,
    retrievalType: 'lexical',
  };
}

function applyContextLimits(rankedChunks, maxChunks, maxCharacters) {
  const selected = [];
  let characterCount = 0;

  for (const rankedChunk of rankedChunks) {
    if (selected.length >= maxChunks || characterCount >= maxCharacters) {
      break;
    }

    const remainingCharacters = maxCharacters - characterCount;
    const text = rankedChunk.text.slice(0, remainingCharacters).trim();

    if (!text) {
      continue;
    }

    selected.push({
      ...rankedChunk,
      text,
      characterCount: text.length,
    });
    characterCount += text.length;
  }

  return selected;
}

function getOverviewChunks(documents) {
  const remaining = documents.map((document) => [...(document.chunks || [])]);
  const selected = [];

  while (remaining.some((chunks) => chunks.length > 0)) {
    for (const chunks of remaining) {
      const chunk = chunks.shift();

      if (chunk) {
        selected.push({
          ...chunk,
          relevanceScore: 1,
          rankingScore: 1,
          matchedTerms: ['document-overview'],
        });
      }
    }
  }

  return selected;
}

export function retrieveRelevantChunks(
  questionAnalysis,
  documents,
  {
    maxChunks = documentConfig.maxContextChunks,
    maxCharacters = documentConfig.maxContextCharacters,
  } = {},
) {
  const documentList = Array.isArray(documents) ? documents : [documents];
  const availableDocuments = documentList.filter(
    (document) => document?.chunks?.length,
  );

  if (availableDocuments.length === 0) {
    return [];
  }

  if (questionAnalysis?.intent === 'overview') {
    return applyContextLimits(
      getOverviewChunks(availableDocuments),
      maxChunks,
      maxCharacters,
    );
  }

  const queryParts = [
    questionAnalysis?.standaloneQuestion,
    ...(questionAnalysis?.searchTerms || []),
  ].filter(Boolean);
  const features = extractLexicalFeatures(queryParts.join(' '));
  const terms = [
    ...new Set(
      [
        ...queryParts,
      ].flatMap(tokenizeForRetrieval),
    ),
  ];

  if (terms.length === 0) {
    return [];
  }

  const rankedChunks = availableDocuments
    .flatMap((document) => {
      const documentTerms = new Set(tokenizeForRetrieval(document.filename));

      return document.chunks.map((chunk) => ({
        ...chunk,
        ...scoreChunk({ ...features, terms }, chunk, documentTerms),
      }));
    })
    .filter((chunk) => (
      chunk.matchedTerms.length > 0
      || chunk.matchedPhrases.length > 0
      || chunk.matchedExactValues.length > 0
    ))
    .sort(
      (left, right) =>
        right.rankingScore - left.rankingScore ||
        right.relevanceScore - left.relevanceScore ||
        left.chunkIndex - right.chunkIndex,
    );

  return applyContextLimits(rankedChunks, maxChunks, maxCharacters);
}
