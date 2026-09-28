import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assessEvidenceSufficiency, mapAnswerClaimsToSources, validateAnswerValues,
} from '../src/services/answerValidationService.js';

const chunks = [
  { documentId: 'd1', chunkId: 'c1', chunkIndex: 0,
    text: 'Operating range is -20°C to 60°C. Model identifier is AX-410.' },
  { documentId: 'd1', chunkId: 'c2', chunkIndex: 1,
    text: 'The warranty begins on March 4, 2026 and lasts 24 months.' },
];

test('detects unsupported numbers, units, dates, and identifiers generically', () => {
  assert.equal(validateAnswerValues('The range is -20°C to 60°C for AX-410.', chunks).valid, true);
  assert.deepEqual(validateAnswerValues('The range is -10°C to 60°C.', chunks).unsupportedValues,
    ['-10°c']);
  assert.equal(validateAnswerValues('The model is AX-999.', chunks).valid, false);
});

test('maps each factual claim only to supporting chunks and reports completeness', () => {
  const result = mapAnswerClaimsToSources(
    'The operating range is -20°C to 60°C. The warranty lasts 24 months.', chunks);
  assert.equal(result.complete, true);
  assert.deepEqual(result.supportingChunks.map((chunk) => chunk.chunkId), ['c1', 'c2']);
});

test('distinguishes relevant but insufficient evidence without another LLM call', () => {
  assert.equal(assessEvidenceSufficiency('What is the AX-410 operating range?', chunks).status,
    'SUFFICIENT_EVIDENCE');
  assert.equal(assessEvidenceSufficiency('What does AX-999 cost?', chunks).status,
    'RELEVANT_BUT_INSUFFICIENT_EVIDENCE');
  assert.equal(assessEvidenceSufficiency('Anything?', []).status, 'NO_RELEVANT_EVIDENCE');
});
