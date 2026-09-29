import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyAnswerRequest, responseStyleInstruction } from '../src/services/responsePolicyService.js';

test('uses the smallest budget for short factual and exact-value questions', () => {
  const factual = classifyAnswerRequest('What is the effective date?');
  assert.equal(factual.type, 'factual');
  assert.ok(factual.maxOutputTokens < classifyAnswerRequest('Explain this policy in detail').maxOutputTokens);
});

test('selects adaptive structures for explanations, summaries, lists, and comparisons', () => {
  assert.equal(classifyAnswerRequest('Why is this tracker being built?').type, 'explanation');
  assert.equal(classifyAnswerRequest('Summarize this document').type, 'summary');
  assert.equal(classifyAnswerRequest('List the required deliverables').type, 'list');
  assert.equal(classifyAnswerRequest('Compare the two notice policies').type, 'comparison');
  assert.match(responseStyleInstruction('factual'), /1-4 sentences/);
  assert.match(responseStyleInstruction('summary'), /Overview/);
});
