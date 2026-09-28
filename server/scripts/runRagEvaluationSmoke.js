import { ragConfig } from '../src/config/env.js';
import { generateEvaluationCases, generateResponse } from '../src/services/aiService.js';
import { buildLLMContext } from '../src/services/contextBuilder.js';
import { generateEmbedding, generateEmbeddings } from '../src/services/embeddingService.js';
import { assessGrounding, NOT_FOUND_ANSWER } from '../src/services/groundingService.js';
import {
  compareEvaluationReports,
  createRagEvaluationService,
} from '../src/services/ragEvaluationService.js';
import { rerankHybridCandidates } from '../src/services/rerankingService.js';
import { retrieveRelevantChunks } from '../src/services/retrievalService.js';
import {
  deleteDocumentVectors,
  searchRelevantChunks,
  upsertDocumentChunks,
} from '../src/services/vectorStoreService.js';

// These are deliberately evaluation-only fixtures. Their wording is never
// imported by the API, retrieval rules, or production prompts.
const fixtures = [
  {
    documentId: 'rag-smoke-legal-v1',
    filename: 'service-agreement.pdf',
    chunks: [
      'Section 7 — Termination. Either party may terminate this agreement with 45 days written notice. A material breach must be cured within 10 calendar days after written notice.',
      'Section 4 — Payment. Invoices are payable within 21 calendar days. Overdue undisputed balances accrue interest at 1.5 percent per month.',
    ],
  },
  {
    documentId: 'rag-smoke-technical-v1',
    filename: 'sensor-controller-manual.docx',
    chunks: [
      'Model SC-410 accepts 24 V DC input and operates from -10°C to 55°C. Disconnect power before wiring the terminal block.',
      'Network reset: press and hold RESET for 8 seconds until the amber status light flashes twice. This restores DHCP and clears saved network settings.',
    ],
  },
  {
    documentId: 'rag-smoke-financial-v1',
    filename: 'quarterly-financial-report.pdf',
    chunks: [
      'For the quarter ended June 30, 2026, revenue was $4.8 million and operating expenses were $3.1 million.',
      'Cash and cash equivalents were $2.4 million on June 30, 2026, compared with $1.9 million on March 31, 2026.',
    ],
  },
];

function prepareDocument(fixture) {
  return {
    ...fixture,
    chunks: fixture.chunks.map((text, chunkIndex) => ({
      chunkId: `${fixture.documentId}:chunk:${chunkIndex}`,
      documentId: fixture.documentId,
      chunkIndex,
      text,
      source: { page: fixture.filename.endsWith('.pdf') ? chunkIndex + 1 : null },
    })),
  };
}

async function retrieve(document, question, { rerankEnabled }) {
  const queryVector = await generateEmbedding(question);
  const semanticChunks = await searchRelevantChunks({
    queryVector,
    documentIds: [document.documentId],
    topK: ragConfig.semanticTopK,
    scoreThreshold: ragConfig.scoreThreshold,
  });
  const lexicalChunks = retrieveRelevantChunks(
    { intent: 'search', standaloneQuestion: question, searchTerms: [] },
    [document],
    { maxChunks: ragConfig.lexicalTopK, maxCharacters: 12_000 },
  );
  const baselineCandidates = rerankHybridCandidates({
    query: question,
    semanticChunks,
    lexicalChunks,
    enabled: false,
    limit: ragConfig.hybridFinalTopK,
  });
  const reranked = rerankEnabled
    ? rerankHybridCandidates({
      query: question,
      semanticChunks,
      lexicalChunks,
      enabled: true,
      limit: ragConfig.rerankTopK,
    })
    : baselineCandidates;

  return {
    candidates: baselineCandidates,
    reranked,
    context: buildLLMContext(reranked),
  };
}

async function answer(question, retrievedChunks) {
  if (retrievedChunks.length === 0) {
    return { answer: NOT_FOUND_ANSWER, grounded: false, sources: [] };
  }

  const result = await generateResponse(question, { chunks: retrievedChunks });
  const grounding = assessGrounding(result.answer, retrievedChunks);
  if (!grounding.grounded) {
    return { answer: NOT_FOUND_ANSWER, grounded: false, sources: [] };
  }

  return {
    answer: result.answer,
    grounded: true,
    sources: retrievedChunks.map((chunk) => ({ chunkId: chunk.chunkId })),
  };
}

const reports = [];

try {
  for (const fixture of fixtures) {
    const document = prepareDocument(fixture);
    const embeddings = await generateEmbeddings(document.chunks.map((chunk) => chunk.text));
    await upsertDocumentChunks({
      documentId: document.documentId,
      chunks: document.chunks,
      embeddings,
      metadata: { filename: document.filename },
    });

    const generatedCases = await generateEvaluationCases(document.chunks, { maxCases: 4 });
    const evaluator = createRagEvaluationService({
      generateCases: async () => generatedCases,
    });
    const run = (rerankEnabled) => evaluator.evaluateDocument({
      document,
      retrieve: ({ question }) => retrieve(document, question, { rerankEnabled }),
      answer: ({ question, retrievedChunks }) => answer(question, retrievedChunks),
      maxCases: 4,
    });
    const baseline = await run(false);
    const reranked = await run(true);
    reports.push({
      document: document.filename,
      baseline,
      reranked,
      comparison: compareEvaluationReports(baseline, reranked),
    });
  }

  process.stdout.write(`${JSON.stringify(reports, null, 2)}\n`);
} finally {
  await Promise.allSettled(fixtures.map(({ documentId }) => deleteDocumentVectors(documentId)));
}
