import test from 'node:test';
import assert from 'node:assert/strict';
import { createDocumentComparisonService, DocumentComparisonError } from '../src/services/documentComparisonService.js';

const chunk = (documentId, chunkId, heading, text, index = 0) => ({ documentId, chunkId, chunkIndex: index, heading, text, source: { page: index + 1 } });
const doc = (id, filename, chunks) => ({ documentId: id, filename, chunks });
const config = { maxSemanticCandidates: 12, maxContextTokens: 3000, maxOutputTokens: 1000 };
const semanticEquivalent = async (candidates) => ({ data: { decisions: candidates.map((candidate) => ({ candidateId: candidate.candidateId, type: 'semantic_equivalent', subtype: 'wording_changed', title: 'Equivalent wording', confidence: 0.93 })) }, usage: { output_tokens: 12 } });

test('detects added, removed, modified, and unchanged content deterministically', async () => {
  const a = doc('a', 'before.pdf', [chunk('a','a1','Overview','Shared overview',0), chunk('a','a2','Payment','Payment is due in 30 days.',1), chunk('a','a3','Retirement','Pension benefit eligibility.',2)]);
  const b = doc('b', 'after.pdf', [chunk('b','b1','Overview','Shared overview',0), chunk('b','b2','Payment','Payment is due in 45 days.',1), chunk('b','b3','Security','Cybersecurity access controls.',2)]);
  const result = await createDocumentComparisonService({ semanticCompare: semanticEquivalent, config })(a,b);
  assert.equal(result.summary.modified, 1); assert.equal(result.summary.added, 1); assert.equal(result.summary.removed, 1);
  assert.equal(result.changes.some((item) => item.before?.value === 'Shared overview'), false);
  assert.equal(result.changes.find((item) => item.type === 'modified').subtype, 'duration_changed');
});

test('normalizes number words as semantic-equivalent without an LLM call', async () => {
  let calls = 0;
  const a = doc('a','a.pdf',[chunk('a','a1','Payment','Payment must be made within thirty days.')]);
  const b = doc('b','b.pdf',[chunk('b','b1','Payment','Payment must be made within 30 days.')]);
  const result = await createDocumentComparisonService({ semanticCompare: async () => { calls += 1; }, config })(a,b);
  assert.equal(result.summary.semanticEquivalent, 1); assert.equal(calls, 0); assert.equal(result.metadata.llmCalls, 0);
});

test('classifies generic exact-value changes', async () => {
  const cases = [
    ['$25,000','currency_changed'], ['12%','percentage_changed'], ['01/02/2026','date_changed'],
    ['30 days','duration_changed'], ['Version 4.2','identifier_changed'], ['80 kg','measurement_changed'],
  ];
  for (const [afterValue, expected] of cases) {
    const a = doc('a','a.pdf',[chunk('a','a1','Terms','Recorded value is 10.')]);
    const b = doc('b','b.pdf',[chunk('b','b1','Terms',`Recorded value is ${afterValue}.`)]);
    const result = await createDocumentComparisonService({ semanticCompare: semanticEquivalent, config })(a,b);
    const subtype = result.changes.find((item) => item.type === 'modified')?.subtype;
    assert.equal(subtype, expected === 'currency_changed' ? 'amount_changed' : expected);
  }
});

test('uses one bounded semantic call for ambiguous wording and accepts uncertain decisions', async () => {
  let calls = 0; let received;
  const compare = createDocumentComparisonService({ semanticCompare: async (candidates) => { calls += 1; received = candidates; return { decisions: candidates.map((candidate) => ({ candidateId: candidate.candidateId, type: 'uncertain', subtype: 'none', title: 'Possibly related', confidence: 0.4 })) }; }, config });
  const a = doc('a','a.pdf',[chunk('a','a1','Support','Assistance may be requested through the service desk.')]);
  const b = doc('b','b.pdf',[chunk('b','b1','Support','Users can contact the support team for assistance.')]);
  const result = await compare(a,b);
  assert.equal(calls, 1); assert.ok(received.length <= config.maxSemanticCandidates); assert.equal(result.summary.uncertain, 1);
});

test('aligns similar headings structurally but marks unrelated documents without forced matches', async () => {
  const related = await createDocumentComparisonService({ semanticCompare: semanticEquivalent, config })(
    doc('a','a.pdf',[chunk('a','a1','Payment Terms','Invoices are settled after approval.')]),
    doc('b','b.pdf',[chunk('b','b1','Payment Conditions','Approved invoices are settled afterward.')]),
  );
  assert.equal(related.relationship, 'related');
  const unrelated = await createDocumentComparisonService({ semanticCompare: semanticEquivalent, config })(
    doc('x','x.pdf',[chunk('x','x1','Botany','Plant cell observations and leaf samples.')]),
    doc('y','y.pdf',[chunk('y','y1','Network','Router firmware installation commands.')]),
  );
  assert.equal(unrelated.relationship, 'unrelated'); assert.equal(unrelated.metadata.llmCalls, 0);
});

test('surfaces conflicting values inside the later document with real sources', async () => {
  const a = doc('a','a.pdf',[chunk('a','a1','Payment','Payment is due in 30 days.')]);
  const b = doc('b','b.pdf',[chunk('b','b1','Payment','Payment is due in 45 days.',0), chunk('b','b2','Payment','Payment is due in 60 days.',1)]);
  const result = await createDocumentComparisonService({ semanticCompare: semanticEquivalent, config })(a,b);
  const conflict = result.changes.find((item) => item.type === 'conflict');
  assert.equal(result.summary.conflicts, 1); assert.equal(conflict.alternatives.length, 2); assert.equal(conflict.alternatives[1].source.chunkId, 'b2');
});

test('rejects same-document, empty-document, and malformed semantic output', async () => {
  const compare = createDocumentComparisonService({ semanticCompare: semanticEquivalent, config });
  const a = doc('a','a.pdf',[chunk('a','a1','Topic','Some text.')]);
  await assert.rejects(() => compare(a,a), DocumentComparisonError);
  await assert.rejects(() => compare(a,doc('b','b.pdf',[])), DocumentComparisonError);
  const malformed = createDocumentComparisonService({ semanticCompare: async () => ({ decisions: [] }), config });
  await assert.rejects(() => malformed(a,doc('b','b.pdf',[chunk('b','b1','Topic','Some revised text.')])), DocumentComparisonError);
});

test('preserves A to B direction and stable evidence identities', async () => {
  const a = doc('a','a.pdf',[chunk('a','a1','Term','Term is 30 days.')]);
  const b = doc('b','b.pdf',[chunk('b','b1','Term','Term is 45 days.')]);
  const compare = createDocumentComparisonService({ semanticCompare: semanticEquivalent, config });
  const ab = await compare(a,b); const ba = await compare(b,a);
  assert.equal(ab.changes[0].before.source.documentId, 'a'); assert.equal(ba.changes[0].before.source.documentId, 'b');
  assert.notEqual(ab.changes[0].changeId, ba.changes[0].changeId);
});
