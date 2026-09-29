import test from 'node:test';
import assert from 'node:assert/strict';
import { createStructuredExtractionService, StructuredExtractionError } from '../src/services/structuredExtractionService.js';

const config = { maxChunksPerBatch: 10, maxContextTokens: 10_000, maxOutputTokens: 1_000 };
const document = { documentId: 'generic-doc', chunks: [
  { documentId: 'generic-doc', chunkId: 'c1', filename: 'uploaded.pdf', text: 'Reference INV-204. Total due is $25,000. Payment is due within 30 days.', source: { page: 1 }, heading: 'Payment' },
  { documentId: 'generic-doc', chunkId: 'c2', filename: 'uploaded.pdf', text: 'Version 4.2 requires operating temperature below 80 C.', source: { page: 2 }, heading: 'Requirements' },
] };
const output = { categories: [
  { name: 'Commercial details', fields: [
    { name: 'Reference', type: 'identifier', value: 'INV-204', sourceChunkIds: ['c1'] },
    { name: 'Total due', type: 'currency', value: '$25,000', sourceChunkIds: ['c1'] },
    { name: 'Payment period', type: 'duration', value: '30 days', sourceChunkIds: ['c1'] },
  ] },
  { name: 'Technical requirements', fields: [
    { name: 'Version', type: 'identifier', value: '4.2', sourceChunkIds: ['c2'] },
    { name: 'Temperature requirement', type: 'condition', value: 'operating temperature below 80 C', sourceChunkIds: ['c2'] },
  ] },
] };

test('extracts a dynamic document-derived schema with verified evidence', async () => {
  const extract = createStructuredExtractionService({ extractBatch: async () => ({ data: output }), config });
  const result = await extract(document);
  assert.deepEqual(result.categories.map((item) => item.name), ['Commercial details', 'Technical requirements']);
  assert.equal(result.categories[0].fields[0].sources[0].heading, 'Payment');
  assert.equal(result.categories[1].fields[1].type, 'condition');
  assert.equal(result.metadata.llmCalls, 1);
});

test('does not impose contract, invoice, policy, or manual field names', async () => {
  const custom = { categories: [{ name: 'Arbitrary research observations', fields: [
    { name: 'Observed specimen', type: 'string', value: 'operating temperature', sourceChunkIds: ['c2'] },
  ] }] };
  const result = await createStructuredExtractionService({ extractBatch: async () => custom, config })(document);
  assert.equal(result.categories[0].fields[0].name, 'Observed specimen');
});

test('rejects an altered exact amount, duration, identifier, or version', async () => {
  for (const value of ['$20,000', '60 days', 'INV-999', '5.7']) {
    const bad = structuredClone(output); bad.categories[0].fields = [{ name: 'Bad value', type: 'unknown', value, sourceChunkIds: ['c1'] }]; bad.categories.splice(1);
    await assert.rejects(() => createStructuredExtractionService({ extractBatch: async () => bad, config })(document), StructuredExtractionError);
  }
});

test('rejects missing or mismatched source chunk IDs', async () => {
  const bad = structuredClone(output); bad.categories[0].fields[0].sourceChunkIds = ['not-available'];
  await assert.rejects(() => createStructuredExtractionService({ extractBatch: async () => bad, config })(document), StructuredExtractionError);
});

test('omits empty values and removes duplicate categories and fields', async () => {
  const repeated = { categories: [
    { name: 'Payment', fields: [{ name: 'Term', type: 'duration', value: '30 days', sourceChunkIds: ['c1'] }, { name: 'Unavailable', type: 'unknown', value: ' ', sourceChunkIds: ['c1'] }] },
    { name: ' payment ', fields: [{ name: ' term ', type: 'duration', value: '30 days', sourceChunkIds: ['c1'] }] },
  ] };
  const result = await createStructuredExtractionService({ extractBatch: async () => repeated, config })(document);
  assert.equal(result.categories.length, 1); assert.equal(result.categories[0].fields.length, 1);
});

test('keeps multiple supported values and marks a conflict', async () => {
  const conflictingDocument = { ...document, chunks: [...document.chunks,
    { documentId: 'generic-doc', chunkId: 'c3', filename: 'uploaded.pdf', text: 'A later section states payment is due within 45 days.', source: { page: 8 } }] };
  const conflicting = { categories: [{ name: 'Payment', fields: [
    { name: 'Payment period', type: 'duration', value: '30 days', sourceChunkIds: ['c1'] },
    { name: 'Payment period', type: 'duration', value: '45 days', sourceChunkIds: ['c3'] },
  ] }] };
  const result = await createStructuredExtractionService({ extractBatch: async () => conflicting, config })(conflictingDocument);
  assert.equal(result.categories[0].fields[0].status, 'conflict');
  assert.deepEqual(result.categories[0].fields[0].values.map((item) => item.value), ['30 days', '45 days']);
});

test('batches large documents and performs one bounded synthesis call', async () => {
  let batchCalls = 0; let synthesisCalls = 0;
  const extract = createStructuredExtractionService({
    extractBatch: async () => { batchCalls += 1; return { data: output, usage: { output_tokens: 20 } }; },
    synthesize: async () => { synthesisCalls += 1; return { data: output, usage: { output_tokens: 10 } }; },
    config: { ...config, maxChunksPerBatch: 1 },
  });
  const result = await extract(document);
  assert.equal(batchCalls, 2); assert.equal(synthesisCalls, 1); assert.equal(result.metadata.llmCalls, 3); assert.equal(result.metadata.approximateOutputTokens, 50);
});

test('rejects empty documents and malformed model output without a live API', async () => {
  const extract = createStructuredExtractionService({ extractBatch: async () => ({ unexpected: true }), config });
  await assert.rejects(() => extract({ documentId: 'empty', chunks: [] }), StructuredExtractionError);
  await assert.rejects(() => extract(document), StructuredExtractionError);
});
