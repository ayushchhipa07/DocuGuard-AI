import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { ragConfig } from '../src/config/env.js';
import { generateResponse } from '../src/services/aiService.js';
import { buildLLMContext } from '../src/services/contextBuilder.js';
import { processUploadedDocument } from '../src/services/documentService.js';
import { generateEmbedding } from '../src/services/embeddingService.js';
import { assessGrounding, NOT_FOUND_ANSWER } from '../src/services/groundingService.js';
import { evaluateDocument } from '../src/services/ragEvaluationService.js';
import { rerankHybridCandidates } from '../src/services/rerankingService.js';
import { retrieveRelevantChunks } from '../src/services/retrievalService.js';
import {
  deleteDocumentVectors,
  searchRelevantChunks,
} from '../src/services/vectorStoreService.js';

const args = process.argv.slice(2);
const fileIndex = args.indexOf('--file');
const filePath = fileIndex >= 0 ? args[fileIndex + 1] : null;

if (!filePath) {
  throw new Error('Provide a test document with --file <document.pdf|document.docx>');
}

const extension = path.extname(filePath).toLowerCase();
const mimeTypes = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
if (!mimeTypes[extension]) throw new Error('Evaluation supports PDF and DOCX files');

const buffer = await readFile(filePath);
const document = await processUploadedDocument({
  buffer,
  size: buffer.length,
  originalname: path.basename(filePath),
  mimetype: mimeTypes[extension],
});

async function retrieve(question) {
  const queryVector = await generateEmbedding(question);
  const semanticChunks = await searchRelevantChunks({
    queryVector,
    documentIds: [document.documentId],
    topK: ragConfig.candidateK,
    scoreThreshold: ragConfig.scoreThreshold,
  });
  const lexicalChunks = retrieveRelevantChunks(
    { intent: 'search', standaloneQuestion: question, searchTerms: [] },
    [document],
    { maxChunks: ragConfig.candidateK, maxCharacters: 12_000 },
  );
  return buildLLMContext(rerankHybridCandidates({ semanticChunks, lexicalChunks }));
}

async function answer(question, retrievedChunks) {
  if (!retrievedChunks.length) {
    return { answer: NOT_FOUND_ANSWER, grounded: false, sources: [] };
  }
  const generated = await generateResponse(question, { chunks: retrievedChunks });
  const grounding = assessGrounding(generated.answer, retrievedChunks);
  return grounding.grounded
    ? {
      answer: generated.answer,
      grounded: true,
      sources: retrievedChunks.map((chunk) => ({ chunkId: chunk.chunkId })),
    }
    : { answer: NOT_FOUND_ANSWER, grounded: false, sources: [] };
}

try {
  const report = await evaluateDocument({
    document,
    retrieve: ({ question }) => retrieve(question),
    answer: ({ question, retrievedChunks }) => answer(question, retrievedChunks),
    maxCases: 20,
  });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} finally {
  await deleteDocumentVectors(document.documentId).catch(() => undefined);
}
