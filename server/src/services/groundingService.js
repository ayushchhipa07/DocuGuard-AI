import { documentConfig } from '../config/env.js';
import { normalizeQuestion, tokenizeForRetrieval } from './questionNormalizer.js';

export const NOT_FOUND_ANSWER =
  "I couldn't find this information in the uploaded documents.";
export const UNVERIFIED_ANSWER =
  "I found related information, but I couldn't verify every requested detail safely. Try a smaller range or include the sheet and column names.";
export const GREETING_ANSWER =
  'Hello! I can help you understand the information contained in your uploaded documents. Please ask me a question about them.';

const numberWords = new Map([
  ['zero', '0'], ['one', '1'], ['two', '2'], ['three', '3'], ['four', '4'],
  ['five', '5'], ['six', '6'], ['seven', '7'], ['eight', '8'], ['nine', '9'],
  ['ten', '10'], ['eleven', '11'], ['twelve', '12'], ['thirteen', '13'],
  ['fourteen', '14'], ['fifteen', '15'], ['sixteen', '16'], ['seventeen', '17'],
  ['eighteen', '18'], ['nineteen', '19'], ['twenty', '20'], ['thirty', '30'],
  ['forty', '40'], ['fifty', '50'], ['sixty', '60'], ['seventy', '70'],
  ['eighty', '80'], ['ninety', '90'], ['hundred', '100'], ['thousand', '1000'],
]);

const nonEvidenceTerms = new Set([
  'according', 'answer', 'context', 'document', 'excerpt', 'information',
  'provided', 'say', 'says', 'state', 'states', 'uploaded',
  'duration', 'exact', 'not', 'resume', 'show', 'stated', 'total', 'year',
]);

function normalizeNumbers(value) {
  return normalizeQuestion(value)
    .split(' ')
    .map((term) => numberWords.get(term) || term)
    .join(' ');
}

function extractNumbers(value) {
  return new Set(normalizeNumbers(value).match(/\b\d+(?:\.\d+)?%?\b/g) || []);
}

function extractUnsupportedCapitalizedTerms(answer, contextTerms) {
  const unsupportedTerms = [];
  const sentencesAndLines = String(answer).split(/(?<=[.!?])\s+|\n+/u);

  for (const sentence of sentencesAndLines) {
    // Markdown headings describe presentation, not document facts. Treating
    // words such as "Points" in "## Key Points" as unsupported named entities
    // caused a grounded streamed answer to be replaced after generation.
    if (/^\s*#{1,6}\s+\S/u.test(sentence)) continue;

    const capitalizedTerms = [
      ...sentence.matchAll(/\b[A-Z][\p{L}-]{2,}\b/gu),
    ];

    for (const [index, match] of capitalizedTerms.entries()) {
      // The first capitalized word in each sentence, heading, or list item is
      // ordinary grammar, not evidence of a named entity. Checking it caused
      // valid summaries with headings such as "Key points" to be discarded.
      if (index === 0) {
        continue;
      }

      // Alphanumeric identifiers such as SC-410 are already checked through
      // token and numeric evidence. Treating the partial "SC-" match as a
      // named entity incorrectly rejects grounded technical answers.
      if (match[0].includes('-') || /\d/.test(sentence[match.index + match[0].length] || '')) {
        continue;
      }

      const term = tokenizeForRetrieval(match[0])[0];

      if (term && !contextTerms.has(term)) {
        unsupportedTerms.push(term);
      }
    }
  }

  return unsupportedTerms;
}

export function assessGrounding(
  answer,
  chunks,
  { minCoverage = documentConfig.minGroundingCoverage } = {},
) {
  if (typeof answer !== 'string' || !answer.trim() || !chunks?.length) {
    return { grounded: false, coverage: 0 };
  }

  const context = chunks.map((chunk) => chunk.text).join(' ');
  const normalizedAnswer = normalizeNumbers(answer);
  const normalizedContext = normalizeNumbers(context);
  const contextTerms = new Set(tokenizeForRetrieval(normalizedContext));
  const answerTerms = tokenizeForRetrieval(normalizedAnswer).filter(
    (term) => !nonEvidenceTerms.has(term),
  );
  const supportedTerms = answerTerms.filter((term) => contextTerms.has(term));
  const answerNumbers = extractNumbers(answer);
  const contextNumbers = extractNumbers(context);
  const unsupportedNumbers = [...answerNumbers].filter(
    (number) => !contextNumbers.has(number),
  );
  const unsupportedCapitalizedTerms = extractUnsupportedCapitalizedTerms(
    answer,
    contextTerms,
  );
  const coverage =
    answerTerms.length === 0 ? 0 : supportedTerms.length / answerTerms.length;

  return {
    grounded:
      coverage >= minCoverage &&
      unsupportedNumbers.length === 0 &&
      unsupportedCapitalizedTerms.length === 0,
    coverage,
    unsupportedNumbers,
    unsupportedCapitalizedTerms,
  };
}
