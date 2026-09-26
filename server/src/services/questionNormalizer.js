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
