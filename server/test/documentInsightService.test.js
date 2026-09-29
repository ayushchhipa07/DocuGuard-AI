import test from 'node:test';
import assert from 'node:assert/strict';
import { createDocumentInsightService, createInsightBatches, DocumentInsightError } from '../src/services/documentInsightService.js';

const chunks = [
  { documentId: 'doc-1', chunkId: 'c1', filename: 'example.pdf', text: 'Effective date: 30 September 2026. Total amount: INR 7,00,000.', source: { page: 1 }, heading: 'Overview' },
  { documentId: 'doc-1', chunkId: 'c2', filename: 'example.pdf', text: 'The applicant must submit the form within 15 days.', source: { page: 2 }, heading: 'Requirements' },
];
const raw = {
  summary: 'The document states an effective date, amount, and submission requirement.', summarySourceChunkIds: ['c1', 'c2'],
  keyFacts: [{ label: 'Submission', value: 'Submit the form', importance: 'high', sourceChunkIds: ['c2'] }],
  importantDates: [{ label: 'Effective date', value: '30 September 2026', context: 'Document effective date', sourceChunkIds: ['c1'] }],
  importantValues: [{ label: 'Total amount', value: 'INR 7,00,000', context: 'Stated total', sourceChunkIds: ['c1'] }],
  conditions: [{ type: 'requirement', description: 'Submit the form within 15 days.', sourceChunkIds: ['c2'] }],
  importantSections: [{ title: 'Requirements', reason: 'Contains the submission rule.', sourceChunkIds: ['c2'] }],
};

test('creates generic grounded insights and maps every citation to stored chunks', async () => {
  const generate = createDocumentInsightService({ analyzeBatch: async () => ({ data: raw }), config: { maxChunksPerBatch: 10, maxContextTokens: 10_000, maxOutputTokens: 1000 } });
  const result = await generate({ documentId: 'doc-1', chunks });
  assert.equal(result.importantDates[0].value, '30 September 2026');
  assert.equal(result.importantValues[0].sources[0].page, 1);
  assert.equal(result.conditions[0].sources[0].chunkId, 'c2');
  assert.equal(result.metadata.llmCalls, 1);
});

test('uses bounded batches and one synthesis call for a large document', async () => {
  let batches = 0; let synthesisCalls = 0;
  const generate = createDocumentInsightService({
    analyzeBatch: async () => { batches += 1; return { data: raw }; },
    synthesize: async () => { synthesisCalls += 1; return { data: raw }; },
    config: { maxChunksPerBatch: 1, maxContextTokens: 10_000, maxOutputTokens: 1000 },
  });
  const result = await generate({ documentId: 'doc-1', chunks });
  assert.equal(batches, 2); assert.equal(synthesisCalls, 1); assert.equal(result.metadata.llmCalls, 3);
});

test('rejects hallucinated exact values and safely omits unavailable citations', async () => {
  const unsupported = structuredClone(raw); unsupported.importantValues[0].value = 'INR 9,00,000';
  const generateUnsupported = createDocumentInsightService({ analyzeBatch: async () => ({ data: unsupported }), config: { maxChunksPerBatch: 10, maxContextTokens: 10_000, maxOutputTokens: 1000 } });
  await assert.rejects(() => generateUnsupported({ documentId: 'doc-1', chunks }), DocumentInsightError);
  const invalidSource = structuredClone(raw); invalidSource.keyFacts[0].sourceChunkIds = ['missing'];
  const generateInvalid = createDocumentInsightService({ analyzeBatch: async () => ({ data: invalidSource }), config: { maxChunksPerBatch: 10, maxContextTokens: 10_000, maxOutputTokens: 1000 } });
  const result = await generateInvalid({ documentId: 'doc-1', chunks });
  assert.deepEqual(result.keyFacts, []);
  assert.equal(result.importantDates[0].sources[0].chunkId, 'c1');
});

test('keeps valid evidence when a citation list also contains an unavailable ID', async () => {
  const mixedSources = structuredClone(raw);
  mixedSources.summarySourceChunkIds = ['missing', 'c1'];
  mixedSources.keyFacts[0].sourceChunkIds = ['missing', 'c2'];
  const generate = createDocumentInsightService({ analyzeBatch: async () => ({ data: mixedSources }), config: { maxChunksPerBatch: 10, maxContextTokens: 10_000, maxOutputTokens: 1000 } });
  const result = await generate({ documentId: 'doc-1', chunks });
  assert.deepEqual(result.summarySources.map((source) => source.chunkId), ['c1']);
  assert.deepEqual(result.keyFacts[0].sources.map((source) => source.chunkId), ['c2']);
});

test('marks differing values with the same dynamic label as a conflict', async () => {
  const conflict = structuredClone(raw);
  conflict.keyFacts = [
    { label: 'Status', value: 'Draft 2026', importance: 'high', sourceChunkIds: ['c1'] },
    { label: ' status ', value: 'Final 2026', importance: 'high', sourceChunkIds: ['c1'] },
  ];
  const generate = createDocumentInsightService({ analyzeBatch: async () => ({ data: conflict }), config: { maxChunksPerBatch: 10, maxContextTokens: 10_000, maxOutputTokens: 1000 } });
  const result = await generate({ documentId: 'doc-1', chunks });
  assert.equal(result.keyFacts[0].status, 'CONFLICT'); assert.equal(result.keyFacts[0].values.length, 2);
});

test('batching honors both chunk and context-token limits', () => {
  const result = createInsightBatches(chunks.map((chunk) => ({ ...chunk, approximateTokens: 100 })), { maxChunksPerBatch: 5, maxContextTokens: 150 });
  assert.deepEqual(result.map((batch) => batch.length), [1, 1]);
});
