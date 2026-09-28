import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRagTrace } from '../src/services/ragTraceService.js';

test('creates a safe evidence trace without request secrets or hidden reasoning', () => {
  const chunk = { documentId: 'd1', chunkId: 'c1', filename: 'file.pdf', text: 'Evidence',
    source: { page: 2 }, rerankScore: 0.8 };
  const trace = createRagTrace({ query: 'Question?', retrievedCandidates: [chunk],
    rerankedCandidates: [chunk], selectedContext: [chunk], generatedAnswer: 'Answer',
    returnedSources: [{ chunkId: 'c1' }] });
  assert.equal(trace.selectedContext[0].page, 2);
  assert.equal(trace.contextTokenCount, 2);
  assert.equal('apiKey' in trace, false);
  assert.equal('chainOfThought' in trace, false);
});
