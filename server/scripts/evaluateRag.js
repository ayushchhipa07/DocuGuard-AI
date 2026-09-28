import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { ragConfig, ragEvaluationConfig } from '../src/config/env.js';
import { generateResponse } from '../src/services/aiService.js';
import { mapAnswerClaimsToSources, validateAnswerValues } from '../src/services/answerValidationService.js';
import { buildLLMContext } from '../src/services/contextBuilder.js';
import { processUploadedDocument } from '../src/services/documentService.js';
import { generateEmbedding, generateEmbeddings } from '../src/services/embeddingService.js';
import { assessGrounding, NOT_FOUND_ANSWER } from '../src/services/groundingService.js';
import { compareEvaluationReports, evaluateDocument,
  generateEvaluationDatasetCases } from '../src/services/ragEvaluationService.js';
import {
  DEFAULT_EVALUATION_ROOT, EvaluationPersistenceError, compareCaseReports,
  createEvaluationDataset, listEvaluationDatasets, loadEvaluationDataset,
  loadEvaluationReport, saveEvaluationDataset, saveEvaluationReport,
  validateDatasetDocuments,
} from '../src/services/ragEvaluationDatasetService.js';
import { rerankHybridCandidates } from '../src/services/rerankingService.js';
import { retrieveRelevantChunks } from '../src/services/retrievalService.js';
import { deleteDocumentVectors, searchRelevantChunks,
  upsertDocumentChunks } from '../src/services/vectorStoreService.js';

const args = process.argv.slice(2);
const option = (name, fallback = null) => {
  const index = args.indexOf(name); return index >= 0 ? args[index + 1] : fallback;
};
const mode = option('--mode', 'current');
const root = path.resolve(option('--root', DEFAULT_EVALUATION_ROOT));
const datasetReference = option('--dataset');
const filePath = option('--file');

function print(value) { process.stdout.write(`${JSON.stringify(value, null, 2)}\n`); }

async function ingestFile(sourcePath) {
  if (!sourcePath) throw new Error('Provide --file <document.pdf|document.docx>');
  const extension = path.extname(sourcePath).toLowerCase();
  const mimeTypes = { '.pdf': 'application/pdf',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
  if (!mimeTypes[extension]) throw new Error('Evaluation supports PDF and DOCX files');
  const buffer = await readFile(sourcePath);
  return processUploadedDocument({ buffer, size: buffer.length,
    originalname: path.basename(sourcePath), mimetype: mimeTypes[extension] });
}

function documentsFromDataset(dataset) {
  return dataset.documentSnapshots.map((snapshot) => ({ documentId: snapshot.documentId,
    filename: snapshot.documentName, format: snapshot.format, mimeType: snapshot.mimeType,
    chunks: structuredClone(snapshot.chunks) }));
}

async function indexDocuments(documents) {
  for (const document of documents) {
    const embeddings = await generateEmbeddings(document.chunks.map((chunk) => chunk.text));
    await upsertDocumentChunks({ documentId: document.documentId, chunks: document.chunks,
      embeddings, metadata: { filename: document.filename } });
  }
}

async function retrieve(documents, { question, documentIds, rerankEnabled }) {
  const scoped = documents.filter((document) => documentIds.includes(document.documentId));
  const semanticChunks = await searchRelevantChunks({ queryVector: await generateEmbedding(question),
    documentIds, topK: ragConfig.semanticTopK, scoreThreshold: ragConfig.scoreThreshold });
  const lexicalChunks = retrieveRelevantChunks(
    { intent: 'search', standaloneQuestion: question, searchTerms: [] }, scoped,
    { maxChunks: ragConfig.lexicalTopK, maxCharacters: 12_000 });
  const candidates = rerankHybridCandidates({ query: question, semanticChunks, lexicalChunks,
    enabled: false, limit: ragConfig.hybridFinalTopK });
  const reranked = rerankEnabled ? rerankHybridCandidates({ query: question,
    semanticChunks, lexicalChunks, enabled: true, limit: ragConfig.rerankTopK }) : candidates;
  return { candidates, reranked, context: buildLLMContext(reranked) };
}

async function answer({ question, retrievedChunks }) {
  if (!retrievedChunks.length) return { answer: NOT_FOUND_ANSWER, grounded: false, sources: [] };
  const generated = await generateResponse(question, { chunks: retrievedChunks });
  const grounding = assessGrounding(generated.answer, retrievedChunks);
  const values = validateAnswerValues(generated.answer, retrievedChunks);
  const mapping = mapAnswerClaimsToSources(generated.answer, retrievedChunks);
  return grounding.grounded && values.valid ? { answer: generated.answer, grounded: true,
    sources: mapping.supportingChunks.map((chunk) => ({ documentId: chunk.documentId,
      chunkId: chunk.chunkId, filename: chunk.filename, page: chunk.source?.page,
      heading: chunk.heading, section: chunk.section, subsection: chunk.subsection })) }
    : { answer: NOT_FOUND_ANSWER, grounded: false, sources: [] };
}

async function run() {
  if (mode === 'list') return print(await listEvaluationDatasets(root));
  if (!datasetReference && mode !== 'generate')
    throw new EvaluationPersistenceError('DATASET_NOT_FOUND', 'Provide --dataset <dataset-id>');

  if (mode === 'show') {
    const dataset = await loadEvaluationDataset(datasetReference, { root });
    return print({ evaluationDatasetId: dataset.evaluationDatasetId,
      documentName: dataset.documentName, documentHash: dataset.documentHash,
      datasetVersion: dataset.datasetVersion, generatorVersion: dataset.generatorVersion,
      createdAt: dataset.createdAt, caseCount: dataset.cases.length,
      answerableCount: dataset.cases.filter((item) => item.expectedBehavior === 'ANSWER').length,
      abstentionCount: dataset.cases.filter((item) => item.expectedBehavior === 'ABSTAIN').length,
      categories: [...new Set(dataset.cases.map((item) => item.type))], cases: dataset.cases });
  }

  if (mode === 'compare') {
    const dataset = await loadEvaluationDataset(datasetReference, { root });
    const baseline = await loadEvaluationReport(root, dataset.evaluationDatasetId, 'baseline');
    const current = await loadEvaluationReport(root, dataset.evaluationDatasetId, 'current');
    const aggregate = compareEvaluationReports(baseline, current,
      { maxRecallDrop: ragEvaluationConfig.maxRecallDrop });
    const table = Object.entries(aggregate.metrics).map(([metric, values]) => ({
      metric, baseline: values.previous, current: values.current, change: values.delta,
      regression: values.regression,
    }));
    const comparison = { ...aggregate, table,
    evaluationDatasetId: dataset.evaluationDatasetId,
    evaluatorVersions: { baseline: baseline.evaluatorVersion, current: current.evaluatorVersion },
    cases: compareCaseReports(baseline, current) };
    const savedTo = await saveEvaluationReport(root, dataset, 'comparison', comparison);
    return print({ savedTo, comparison });
  }

  let documents = [];
  try {
    if (mode === 'generate') {
      const document = await ingestFile(filePath); documents = [document];
      const generated = await generateEvaluationDatasetCases(documents,
        { maxCasesPerDocument: ragEvaluationConfig.casesPerDocument });
      const dataset = createEvaluationDataset({ documents, cases: generated });
      const savedTo = await saveEvaluationDataset(root, dataset, { useDatasetId: true });
      return print({ evaluationDatasetId: dataset.evaluationDatasetId, savedTo,
        documentName: dataset.documentName, documentHash: dataset.documentHash,
        caseCount: dataset.cases.length, rejectedCaseCount: dataset.generationSummary.invalidCases });
    }

    const dataset = await loadEvaluationDataset(datasetReference, { root });
    documents = documentsFromDataset(dataset);
    const version = validateDatasetDocuments(dataset, documents);
    if (!version.valid) throw new EvaluationPersistenceError(version.code,
      `Dataset document mismatch. Generate a new dataset for: ${version.staleDocuments.join(', ')}`);
    await indexDocuments(documents);
    const report = await evaluateDocument({ documents, document: documents[0], dataset,
      retrieve: ({ question, documentIds }) => retrieve(documents,
        { question, documentIds, rerankEnabled: mode !== 'baseline' }),
      answer, maxCases: ragEvaluationConfig.casesPerDocument });
    const reportName = mode === 'baseline' ? 'baseline' : 'current';
    const savedTo = await saveEvaluationReport(root, dataset, reportName, report);
    return print({ evaluationDatasetId: dataset.evaluationDatasetId, reportName, savedTo,
      totalCases: report.totalCases, retrieval: report.retrieval,
      reranking: report.reranking, answer: report.answer, citation: report.citation,
      abstention: report.abstention, failures: report.failures });
  } finally {
    await Promise.allSettled(documents.map((document) => deleteDocumentVectors(document.documentId)));
  }
}

try { await run(); }
catch (error) {
  print({ success: false, code: error?.code || 'EVALUATION_FAILED',
    message: error?.message || 'Evaluation failed' });
  process.exitCode = 1;
}
