import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assessGrounding } from '../src/services/groundingService.js';

const chunks = [{ text: 'The notice period is 30 days for permanent employees.' }];

test('accepts a response whose claims are covered by document context', () => {
  assert.equal(assessGrounding('The notice period is thirty days for permanent employees.', chunks).grounded, true);
});

test('accepts a grounded multi-sentence summary with common sentence starters', () => {
  const summaryChunks = [{
    text: 'Ayush Chhipa is a full-stack developer. Skills include React, Node.js, Express, MySQL, JavaScript, HTML and CSS. He has built web applications and document management tools.',
  }];
  const summary = 'Ayush Chhipa is a full-stack developer with skills in React, Node.js, Express, MySQL, JavaScript, HTML, and CSS. The document says he has built web applications and document management tools. It summarizes his technical experience.';

  assert.equal(assessGrounding(summary, summaryChunks).grounded, true);
});

test('accepts grounded summaries that use headings and list-item labels', () => {
  const policyChunks = [{
    text: 'Employees work Monday to Friday. Permanent employees receive twelve casual leave days. The notice period is thirty days.',
  }];
  const summary = '**Key points:**\n- Working schedule: Monday to Friday.\n- Leave: Permanent employees receive 12 casual leave days.\n- Notice: The notice period is 30 days.';

  assert.equal(assessGrounding(summary, policyChunks).grounded, true);
});

test('does not treat Markdown presentation headings as unsupported document entities', () => {
  const context = [{ text: 'The assignment requires email open tracking and a recipient dashboard.' }];
  const answer = '## Overview\nThe assignment requires email open tracking.\n\n## Key Points\n- It requires a recipient dashboard.';
  const result = assessGrounding(answer, context);
  assert.equal(result.grounded, true);
  assert.deepEqual(result.unsupportedCapitalizedTerms, []);
});

test('accepts a supported partial answer when an exact duration is not stated', () => {
  const resumeChunks = [{
    text: 'Professional Experience: Businessnow — Full Stack Developer — June 2023 to Present.',
  }];
  const answer = 'The resume shows experience from June 2023 to Present, but the exact duration in years is not stated in the document.';

  assert.equal(assessGrounding(answer, resumeChunks).grounded, true);
});

test('rejects unsupported numbers and named entities', () => {
  assert.equal(assessGrounding('The notice period is 90 days.', chunks).grounded, false);
  assert.equal(assessGrounding('The policy was approved by Satya Nadella.', chunks).grounded, false);
  assert.equal(assessGrounding('The policy was approved by **Satya Nadella**.', chunks).grounded, false);
});

test('rejects an empty answer or missing context', () => {
  assert.equal(assessGrounding('', chunks).grounded, false);
  assert.equal(assessGrounding('The notice period is 30 days.', []).grounded, false);
});
