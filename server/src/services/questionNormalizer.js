const stopWords = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'but',
  'can',
  'currently',
  'document',
  'does',
  'for',
  'from',
  'get',
  'how',
  'i',
  'in',
  'inside',
  'is',
  'it',
  'me',
  'of',
  'on',
  'or',
  'please',
  'tell',
  'that',
  'the',
  'this',
  'to',
  'was',
  'what',
  'when',
  'where',
  'which',
  'who',
  'with',
  'you',
]);

function stemTerm(term) {
  if (term.length > 5 && term.endsWith('ies')) {
    return `${term.slice(0, -3)}y`;
  }

  if (term.length > 3 && term.endsWith('s')) {
    return term.slice(0, -1);
  }

  return term;
}

export function normalizeQuestion(value) {
  if (typeof value !== 'string') {
    return '';
  }

  return value
    .normalize('NFKC')
    .toLocaleLowerCase('en')
    .replace(/[’']/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenizeForRetrieval(value) {
  const normalized = normalizeQuestion(value);

  if (!normalized) {
    return [];
  }

  return [
    ...new Set(
      normalized
        .split(/\s+/)
        .map(stemTerm)
        .filter((term) => term.length > 1 && !stopWords.has(term)),
    ),
  ];
}

function unique(values) {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

export function extractLexicalFeatures(value) {
  const original = typeof value === 'string' ? value.normalize('NFKC') : '';
  const quotedPhrases = unique([
    ...original.matchAll(/["“”]([^"“”]{2,120})["“”]/gu),
  ].map((match) => match[1].toLocaleLowerCase('en')));
  const exactCandidates = unique([
    ...(original.match(/\p{Sc}\s?\d[\d,.]*/gu) || []),
    ...(original.match(/\b\d{1,4}(?:[./-]\d{1,4})+\b/gu) || []),
    ...(original.match(/\b(?=[\p{L}\d.-]*\d)[\p{L}\d]+(?:[.-][\p{L}\d]+)+\b/gu) || []),
    ...(original.match(/\b\d+(?:\.\d+)+\b/gu) || []),
  ].map((match) => match.toLocaleLowerCase('en')));

  return {
    normalized: normalizeQuestion(original),
    terms: tokenizeForRetrieval(original),
    quotedPhrases,
    exactCandidates,
  };
}
