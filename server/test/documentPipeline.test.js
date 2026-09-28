import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chunkDocument } from '../src/services/documentChunker.js';
import {
  normalizeQuestion,
  tokenizeForRetrieval,
} from '../src/services/questionNormalizer.js';
import { retrieveRelevantChunks } from '../src/services/retrievalService.js';
import { normalizeExtractedText } from '../src/services/textNormalizer.js';

function searchAnalysis(standaloneQuestion, searchTerms) {
  return { intent: 'search', standaloneQuestion, searchTerms };
}

test('normalizes extraction artifacts without changing meaningful text', () => {
  const normalized = normalizeExtractedText(
    '  Leave\u00a0policy\r\n\r\n\r\nEmployees\t\treceive 12 days.\u0000  ',
  );

  assert.equal(normalized, 'Leave policy\n\nEmployees receive 12 days.');
  assert.equal(normalizeExtractedText(null), '');
  assert.equal(normalizeExtractedText(undefined), '');
});

test('creates deterministic chunks with IDs, sizes, and source metadata', () => {
  const options = {
    documentId: 'document-1',
    sections: [{ text: 'A'.repeat(1_200), page: 4 }],
    chunkSize: 500,
    overlap: 50,
  };
  const firstRun = chunkDocument(options);
  const secondRun = chunkDocument(options);

  assert.deepEqual(firstRun, secondRun);
  assert.equal(firstRun.length, 3);
  assert.equal(firstRun[0].chunkId, 'document-1:chunk:0');
  assert.equal(firstRun[0].chunkIndex, 0);
  assert.equal(firstRun[0].documentId, 'document-1');
  assert.equal(firstRun[0].characterCount, 500);
  assert.equal(firstRun[0].approximateTokens, 125);
  assert.equal(firstRun[0].source.page, 4);
});

test('preserves the configured overlap between adjacent chunks', () => {
  const chunks = chunkDocument({
    documentId: 'overlap-test',
    sections: [{ text: '0123456789'.repeat(80), page: null }],
    chunkSize: 300,
    overlap: 40,
  });

  assert.equal(chunks[0].text.slice(-40), chunks[1].text.slice(0, 40));
});

test('normalizes related leave questions deterministically', () => {
  assert.equal(
    normalizeQuestion('  How many Casual Leaves do employees get? '),
    'how many casual leaves do employees get',
  );
  assert.deepEqual(tokenizeForRetrieval('casual leaves for employees'), [
    'casual',
    'leave',
    'employee',
  ]);
});

test('selects only relevant chunks within count and character limits', () => {
  const document = {
    chunks: [
      {
        chunkId: 'chunk-0',
        documentId: 'doc-1',
        chunkIndex: 0,
        text: 'The office opens at nine every weekday.',
        source: { page: 1 },
      },
      {
        chunkId: 'chunk-1',
        documentId: 'doc-1',
        chunkIndex: 1,
        text: 'Employees receive twelve casual leave days every year.',
        source: { page: 2 },
      },
      {
        chunkId: 'chunk-2',
        documentId: 'doc-1',
        chunkIndex: 2,
        text: 'The notice period is thirty days for permanent employees.',
        source: { page: 3 },
      },
    ],
  };

  const results = retrieveRelevantChunks(
    searchAnalysis('How many casual leaves do I get?', ['casual leave']),
    document,
    { maxChunks: 1, maxCharacters: 120 },
  );

  assert.equal(results.length, 1);
  assert.equal(results[0].chunkId, 'chunk-1');
  assert.ok(results[0].text.length <= 120);
  assert.equal(results[0].source.page, 2);
});

test('selects initial chunks deterministically for an explicit document summary', () => {
  const document = {
    chunks: [
      {
        chunkId: 'chunk-0',
        documentId: 'doc-1',
        chunkIndex: 0,
        text: 'First section content.',
        source: { page: null },
      },
      {
        chunkId: 'chunk-1',
        documentId: 'doc-1',
        chunkIndex: 1,
        text: 'Second section content.',
        source: { page: null },
      },
      {
        chunkId: 'chunk-2',
        documentId: 'doc-1',
        chunkIndex: 2,
        text: 'Third section content.',
        source: { page: null },
      },
    ],
  };

  const results = retrieveRelevantChunks({
    intent: 'overview',
    standaloneQuestion: 'Summarize the document',
    searchTerms: [],
  }, document, {
    maxChunks: 2,
    maxCharacters: 1_000,
  });

  assert.deepEqual(
    results.map((chunk) => chunk.chunkId),
    ['chunk-0', 'chunk-1'],
  );
});

test('returns no context for an unrelated programming request', () => {
  const document = {
    chunks: [{
      chunkId: 'chunk-0', documentId: 'doc-1', chunkIndex: 0,
      text: 'Employees receive twelve casual leave days every year.', source: { page: 2 },
    }],
  };

  const results = retrieveRelevantChunks(
    searchAnalysis(
      'Write a Hello World program in JavaScript.',
      ['hello world', 'JavaScript program'],
    ),
    document,
  );

  assert.deepEqual(results, []);
});

test('ranks relevant chunks across multiple documents without mixing unrelated content', () => {
  const documents = [
    { chunks: [{ chunkId: 'office', documentId: 'doc-1', chunkIndex: 0, text: 'The office opens at nine.', source: { page: 1 } }] },
    { chunks: [{ chunkId: 'leave', documentId: 'doc-2', chunkIndex: 0, text: 'Employees receive twelve casual leave days.', source: { page: null } }] },
  ];

  const results = retrieveRelevantChunks(
    searchAnalysis(
      'How many casual leave days do employees receive?',
      ['casual leave', 'employees'],
    ),
    documents,
  );

  assert.equal(results.length, 1);
  assert.equal(results[0].documentId, 'doc-2');
});

test('uses dynamically analyzed terms for a short abbreviation', () => {
  const document = {
    chunks: [{
      chunkId: 'leave', documentId: 'doc-1', chunkIndex: 0,
      text: 'Casual leave is available to permanent employees.', source: { page: null },
    }],
  };

  const results = retrieveRelevantChunks(
    searchAnalysis('Which employees receive CL?', ['casual leave', 'employees']),
    document,
  );

  assert.equal(results.length, 1);
  assert.equal(results[0].chunkId, 'leave');
});

test('retrieves resume context for conversational questions and common typos', () => {
  const document = {
    filename: 'Ayush_Chhipa_Full_Stack_Developer.pdf',
    chunks: [
      {
        chunkId: 'profile', documentId: 'resume', chunkIndex: 0,
        text: 'Ayush Chhipa is a full-stack developer.', source: { page: 1 },
      },
      {
        chunkId: 'experience', documentId: 'resume', chunkIndex: 1,
        text: 'Professional Experience: Businessnow, June 2023 to Present.', source: { page: 1 },
      },
    ],
  };

  const experienceResults = retrieveRelevantChunks(
    searchAnalysis(
      'What experience does Ayush have?',
      ['Ayush', 'professional experience', 'employment history'],
    ),
    document,
  );
  const employmentResults = retrieveRelevantChunks(
    searchAnalysis(
      'Which company does Ayush currently work for?',
      ['Ayush', 'company', 'employer', 'work'],
    ),
    document,
  );

  assert.equal(experienceResults[0].chunkId, 'experience');
  assert.ok(employmentResults.length > 0);
});

test('lexical retrieval preserves exact phrases, amounts, dates, identifiers, and clauses', () => {
  const document = {
    filename: 'reference.pdf',
    chunks: [
      {
        chunkId: 'exact', documentId: 'reference', chunkIndex: 0,
        text: 'Clause 7.3 lists ₹1,25,000 for item INV-2026-001 on 15/09/2026. API v2.4 remains supported.',
        heading: 'Reference Values', source: { page: 4 },
      },
      {
        chunkId: 'other', documentId: 'reference', chunkIndex: 1,
        text: 'General background information appears here.', source: { page: 5 },
      },
    ],
  };

  for (const query of [
    '"INV-2026-001"',
    '₹1,25,000',
    '15/09/2026',
    'Clause 7.3',
    'API v2.4',
  ]) {
    const [result] = retrieveRelevantChunks(
      searchAnalysis(query, []),
      document,
    );
    assert.equal(result.chunkId, 'exact');
    assert.ok(result.lexicalScore > 0);
    assert.equal(result.heading, 'Reference Values');
  }
});

test('lexical retrieval searches only the documents supplied by the authorized scope', () => {
  const authorized = {
    filename: 'selected.pdf',
    chunks: [{
      chunkId: 'allowed', documentId: 'allowed-document', chunkIndex: 0,
      text: 'Reference code ZX-410 is enabled.', source: { page: 1 },
    }],
  };
  const unselected = {
    filename: 'private.pdf',
    chunks: [{
      chunkId: 'private', documentId: 'private-document', chunkIndex: 0,
      text: 'Reference code ZX-410 contains private details.', source: { page: 1 },
    }],
  };

  const results = retrieveRelevantChunks(
    searchAnalysis('ZX-410', []),
    [authorized],
  );

  assert.deepEqual(results.map((result) => result.documentId), ['allowed-document']);
  assert.ok(!results.some((result) => result.documentId === unselected.chunks[0].documentId));
});
