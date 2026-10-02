import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';

const envFilePath = fileURLToPath(new URL('../../.env', import.meta.url));

// Existing process variables take precedence over values in server/.env.
loadEnv({ path: envFilePath, quiet: true });

function readPort(value) {
  const port = Number(value || 3000);

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }

  return port;
}

function readInteger(name, value, fallback, { min = 0, max = Infinity } = {}) {
  const configuredValue = value === undefined || value === '' ? fallback : value;
  const parsedValue = Number(configuredValue);

  if (
    !Number.isInteger(parsedValue) ||
    parsedValue < min ||
    parsedValue > max
  ) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }

  return parsedValue;
}

function readNumber(name, value, fallback, { min = 0, max = Infinity } = {}) {
  const configuredValue = value === undefined || value === '' ? fallback : value;
  const parsedValue = Number(configuredValue);

  if (!Number.isFinite(parsedValue) || parsedValue < min || parsedValue > max) {
    throw new Error(`${name} must be a number between ${min} and ${max}.`);
  }

  return parsedValue;
}

function readBoolean(name, value, fallback = false) {
  if (value === undefined || value === '') return fallback;
  if (String(value).toLowerCase() === 'true') return true;
  if (String(value).toLowerCase() === 'false') return false;
  throw new Error(`${name} must be either true or false.`);
}

function readLogLevel(value) {
  const level = String(value || 'info').toLowerCase();
  if (!['debug', 'info', 'warn', 'error'].includes(level)) {
    throw new Error('LOG_LEVEL must be one of debug, info, warn, or error.');
  }
  return level;
}

export function isApiKeyConfigured(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    return false;
  }

  const normalizedValue = value.trim().toLowerCase();
  const placeholderValues = new Set([
    'your_api_key_here',
    'replace_me',
    'placeholder',
  ]);

  return !placeholderValues.has(normalizedValue);
}

export const serverConfig = Object.freeze({
  nodeEnv: process.env.NODE_ENV || 'development',
  host: process.env.HOST || '0.0.0.0',
  port: readPort(process.env.PORT),
});

export const loggingConfig = Object.freeze({
  level: readLogLevel(process.env.LOG_LEVEL),
  directory: process.env.LOG_DIRECTORY
    || fileURLToPath(new URL('../../logs', import.meta.url)),
  fileEnabled: readBoolean('LOG_TO_FILE', process.env.LOG_TO_FILE, true),
  consoleEnabled: readBoolean('LOG_TO_CONSOLE', process.env.LOG_TO_CONSOLE, true),
  maxFileSizeBytes: readInteger(
    'LOG_MAX_FILE_SIZE_MB', process.env.LOG_MAX_FILE_SIZE_MB, 20, { min: 1, max: 1_024 },
  ) * 1024 * 1024,
  retentionDays: readInteger(
    'LOG_RETENTION_DAYS', process.env.LOG_RETENTION_DAYS, 14, { min: 1, max: 365 },
  ),
});

export const aiConfig = Object.freeze({
  provider: process.env.AI_PROVIDER || 'not-configured',
  model: process.env.AI_MODEL || 'not-configured',
  apiKeyConfigured: isApiKeyConfigured(process.env.OPENAI_API_KEY),
  maxOutputTokens: readInteger(
    'MAX_OUTPUT_TOKENS',
    process.env.MAX_OUTPUT_TOKENS,
    350,
    { min: 50, max: 2_000 },
  ),
  simpleMaxOutputTokens: readInteger(
    'CHAT_SIMPLE_MAX_OUTPUT_TOKENS', process.env.CHAT_SIMPLE_MAX_OUTPUT_TOKENS, 180,
    { min: 50, max: 600 },
  ),
  standardMaxOutputTokens: readInteger(
    'CHAT_STANDARD_MAX_OUTPUT_TOKENS', process.env.CHAT_STANDARD_MAX_OUTPUT_TOKENS, 350,
    { min: 100, max: 1_000 },
  ),
  detailedMaxOutputTokens: readInteger(
    'CHAT_DETAILED_MAX_OUTPUT_TOKENS', process.env.CHAT_DETAILED_MAX_OUTPUT_TOKENS, 700,
    { min: 200, max: 2_000 },
  ),
  requestTimeoutMs: readInteger(
    'AI_REQUEST_TIMEOUT_MS',
    process.env.AI_REQUEST_TIMEOUT_MS,
    30_000,
    { min: 1_000, max: 120_000 },
  ),
  maxRetries: readInteger(
    'AI_MAX_RETRIES',
    process.env.AI_MAX_RETRIES,
    2,
    { min: 0, max: 5 },
  ),
});

export const embeddingConfig = Object.freeze({
  model: process.env.EMBEDDING_MODEL || 'not-configured',
  batchSize: readInteger(
    'EMBEDDING_BATCH_SIZE',
    process.env.EMBEDDING_BATCH_SIZE,
    128,
    { min: 1, max: 2_048 },
  ),
});

export const vectorStoreConfig = Object.freeze({
  url: process.env.QDRANT_URL || 'not-configured',
  apiKeyConfigured: isApiKeyConfigured(process.env.QDRANT_API_KEY),
  collectionName: process.env.QDRANT_COLLECTION_NAME || 'not-configured',
  requestTimeoutMs: readInteger(
    'QDRANT_REQUEST_TIMEOUT_MS',
    process.env.QDRANT_REQUEST_TIMEOUT_MS,
    10_000,
    { min: 1_000, max: 120_000 },
  ),
});

export const ragConfig = Object.freeze({
  topK: readInteger('RAG_TOP_K', process.env.RAG_TOP_K, 4, {
    min: 1,
    max: 20,
  }),
  scoreThreshold: readNumber(
    'RAG_SCORE_THRESHOLD',
    process.env.RAG_SCORE_THRESHOLD,
    0.35,
    { min: -1, max: 1 },
  ),
  debug: readBoolean('RAG_DEBUG', process.env.RAG_DEBUG, false),
  hybridEnabled: readBoolean(
    'HYBRID_SEARCH_ENABLED',
    process.env.HYBRID_SEARCH_ENABLED ?? process.env.RAG_HYBRID_ENABLED,
    true,
  ),
  candidateK: readInteger('RAG_CANDIDATE_K', process.env.RAG_CANDIDATE_K, 8, {
    min: 1,
    max: 40,
  }),
  lexicalThreshold: readNumber(
    'RAG_LEXICAL_THRESHOLD',
    process.env.RAG_LEXICAL_THRESHOLD,
    0.5,
    { min: 0, max: 1 },
  ),
  semanticWeight: readNumber(
    'HYBRID_SEMANTIC_WEIGHT',
    process.env.HYBRID_SEMANTIC_WEIGHT,
    0.7,
    { min: 0, max: 1 },
  ),
  lexicalWeight: readNumber(
    'HYBRID_LEXICAL_WEIGHT',
    process.env.HYBRID_LEXICAL_WEIGHT,
    0.3,
    { min: 0, max: 1 },
  ),
  semanticTopK: readInteger(
    'HYBRID_SEMANTIC_TOP_K',
    process.env.HYBRID_SEMANTIC_TOP_K,
    8,
    { min: 1, max: 40 },
  ),
  lexicalTopK: readInteger(
    'HYBRID_LEXICAL_TOP_K',
    process.env.HYBRID_LEXICAL_TOP_K,
    8,
    { min: 1, max: 40 },
  ),
  hybridFinalTopK: readInteger(
    'HYBRID_FINAL_TOP_K',
    process.env.HYBRID_FINAL_TOP_K,
    8,
    { min: 1, max: 40 },
  ),
  rerankEnabled: readBoolean(
    'RERANK_ENABLED',
    process.env.RERANK_ENABLED,
    true,
  ),
  rerankTopK: readInteger(
    'RERANK_TOP_K',
    process.env.RERANK_TOP_K,
    8,
    { min: 1, max: 40 },
  ),
  rerankHybridWeight: readNumber(
    'RERANK_HYBRID_WEIGHT',
    process.env.RERANK_HYBRID_WEIGHT,
    0.7,
    { min: 0, max: 1 },
  ),
  rerankCoverageWeight: readNumber(
    'RERANK_COVERAGE_WEIGHT',
    process.env.RERANK_COVERAGE_WEIGHT,
    0.15,
    { min: 0, max: 1 },
  ),
  rerankExactWeight: readNumber(
    'RERANK_EXACT_WEIGHT',
    process.env.RERANK_EXACT_WEIGHT,
    0.1,
    { min: 0, max: 1 },
  ),
  rerankMetadataWeight: readNumber(
    'RERANK_METADATA_WEIGHT',
    process.env.RERANK_METADATA_WEIGHT,
    0.05,
    { min: 0, max: 1 },
  ),
  finalContextTopK: readInteger(
    'RAG_FINAL_CONTEXT_TOP_K',
    process.env.RAG_FINAL_CONTEXT_TOP_K,
    4,
    { min: 1, max: 12 },
  ),
});

export const ragEvaluationConfig = Object.freeze({
  casesPerDocument: readInteger('RAG_EVAL_CASES_PER_DOCUMENT',
    process.env.RAG_EVAL_CASES_PER_DOCUMENT, 30, { min: 1, max: 30 }),
  maxRecallDrop: readNumber('RAG_EVAL_MAX_RECALL_DROP',
    process.env.RAG_EVAL_MAX_RECALL_DROP, 0.05, { min: 0, max: 1 }),
});

if (ragConfig.semanticWeight + ragConfig.lexicalWeight <= 0) {
  throw new Error('At least one hybrid retrieval weight must be greater than zero.');
}

if (
  ragConfig.rerankHybridWeight
  + ragConfig.rerankCoverageWeight
  + ragConfig.rerankExactWeight
  + ragConfig.rerankMetadataWeight <= 0
) {
  throw new Error('At least one deterministic reranking weight must be greater than zero.');
}

const chunkSize = readInteger(
  'DOCUMENT_CHUNK_SIZE',
  process.env.DOCUMENT_CHUNK_SIZE,
  1_800,
  { min: 300, max: 20_000 },
);
const chunkOverlap = readInteger(
  'DOCUMENT_CHUNK_OVERLAP',
  process.env.DOCUMENT_CHUNK_OVERLAP,
  200,
  { min: 0, max: 5_000 },
);

if (chunkOverlap >= chunkSize) {
  throw new Error(
    'DOCUMENT_CHUNK_OVERLAP must be smaller than DOCUMENT_CHUNK_SIZE.',
  );
}

export const documentConfig = Object.freeze({
  maxFileSizeMb: readInteger(
    'DOCUMENT_MAX_FILE_SIZE_MB',
    process.env.DOCUMENT_MAX_FILE_SIZE_MB,
    5,
    { min: 1, max: 25 },
  ),
  chunkSize,
  chunkOverlap,
  maxContextChunks: readInteger(
    'MAX_CONTEXT_CHUNKS',
    process.env.MAX_CONTEXT_CHUNKS,
    4,
    { min: 1, max: 12 },
  ),
  maxContextCharacters: readInteger(
    'MAX_CONTEXT_CHARACTERS',
    process.env.MAX_CONTEXT_CHARACTERS,
    6_000,
    { min: 500, max: 50_000 },
  ),
  maxContextTokens: readInteger(
    'RAG_MAX_CONTEXT_TOKENS',
    process.env.RAG_MAX_CONTEXT_TOKENS,
    1_500,
    { min: 100, max: 20_000 },
  ),
  maxConversationMessages: readInteger(
    'RAG_MAX_HISTORY_MESSAGES',
    process.env.RAG_MAX_HISTORY_MESSAGES ?? process.env.MAX_CONVERSATION_MESSAGES,
    6,
    { min: 0, max: 20 },
  ),
  maxDocumentsPerQuery: readInteger(
    'MAX_DOCUMENTS_PER_QUERY',
    process.env.MAX_DOCUMENTS_PER_QUERY,
    10,
    { min: 1, max: 25 },
  ),
  minGroundingCoverage: readNumber(
    'MIN_GROUNDING_COVERAGE',
    process.env.MIN_GROUNDING_COVERAGE,
    0.55,
    { min: 0.1, max: 1 },
  ),
  documentTtlMinutes: readInteger(
    'DOCUMENT_TTL_MINUTES',
    process.env.DOCUMENT_TTL_MINUTES,
    60,
    { min: 5, max: 1_440 },
  ),
  maxStoredDocuments: readInteger(
    'MAX_STORED_DOCUMENTS',
    process.env.MAX_STORED_DOCUMENTS,
    100,
    { min: 1, max: 10_000 },
  ),
  maxExtractedCharacters: readInteger(
    'MAX_EXTRACTED_CHARACTERS',
    process.env.MAX_EXTRACTED_CHARACTERS,
    1_000_000,
    { min: 10_000, max: 10_000_000 },
  ),
  maxExcelSheets: readInteger(
    'EXCEL_MAX_SHEETS', process.env.EXCEL_MAX_SHEETS, 50,
    { min: 1, max: 250 },
  ),
  maxExcelRowsPerSheet: readInteger(
    'EXCEL_MAX_ROWS_PER_SHEET', process.env.EXCEL_MAX_ROWS_PER_SHEET, 50_000,
    { min: 100, max: 250_000 },
  ),
  maxExcelColumnsPerSheet: readInteger(
    'EXCEL_MAX_COLUMNS_PER_SHEET', process.env.EXCEL_MAX_COLUMNS_PER_SHEET, 256,
    { min: 10, max: 16_384 },
  ),
  maxExcelCells: readInteger(
    'EXCEL_MAX_CELLS', process.env.EXCEL_MAX_CELLS, 500_000,
    { min: 1_000, max: 5_000_000 },
  ),
  maxExcelZipEntries: readInteger(
    'EXCEL_MAX_ZIP_ENTRIES', process.env.EXCEL_MAX_ZIP_ENTRIES, 10_000,
    { min: 100, max: 50_000 },
  ),
  maxExcelUncompressedMb: readInteger(
    'EXCEL_MAX_UNCOMPRESSED_MB', process.env.EXCEL_MAX_UNCOMPRESSED_MB, 50,
    { min: 5, max: 250 },
  ),
  maxExcelFormulaLength: readInteger(
    'EXCEL_MAX_FORMULA_LENGTH', process.env.EXCEL_MAX_FORMULA_LENGTH, 2_000,
    { min: 100, max: 10_000 },
  ),
});

export const documentInsightConfig = Object.freeze({
  maxChunksPerBatch: readInteger('DOCUMENT_INSIGHT_MAX_CHUNKS_PER_BATCH', process.env.DOCUMENT_INSIGHT_MAX_CHUNKS_PER_BATCH, 6, { min: 1, max: 20 }),
  maxContextTokens: readInteger('DOCUMENT_INSIGHT_MAX_CONTEXT_TOKENS', process.env.DOCUMENT_INSIGHT_MAX_CONTEXT_TOKENS, 4_000, { min: 500, max: 20_000 }),
  maxOutputTokens: readInteger('DOCUMENT_INSIGHT_MAX_OUTPUT_TOKENS', process.env.DOCUMENT_INSIGHT_MAX_OUTPUT_TOKENS, 3_000, { min: 300, max: 4_000 }),
});

export const structuredExtractionConfig = Object.freeze({
  maxChunksPerBatch: readInteger('STRUCTURED_EXTRACTION_MAX_CHUNKS_PER_BATCH', process.env.STRUCTURED_EXTRACTION_MAX_CHUNKS_PER_BATCH, 6, { min: 1, max: 20 }),
  maxContextTokens: readInteger('STRUCTURED_EXTRACTION_MAX_CONTEXT_TOKENS', process.env.STRUCTURED_EXTRACTION_MAX_CONTEXT_TOKENS, 4_000, { min: 500, max: 20_000 }),
  maxOutputTokens: readInteger('STRUCTURED_EXTRACTION_MAX_OUTPUT_TOKENS', process.env.STRUCTURED_EXTRACTION_MAX_OUTPUT_TOKENS, 1_500, { min: 300, max: 4_000 }),
  maxSpreadsheetRecords: readInteger('STRUCTURED_EXTRACTION_MAX_SPREADSHEET_RECORDS', process.env.STRUCTURED_EXTRACTION_MAX_SPREADSHEET_RECORDS, 5_000, { min: 100, max: 25_000 }),
});

export const documentComparisonConfig = Object.freeze({
  maxSemanticCandidates: readInteger('DOCUMENT_COMPARISON_MAX_SEMANTIC_CANDIDATES', process.env.DOCUMENT_COMPARISON_MAX_SEMANTIC_CANDIDATES, 12, { min: 0, max: 30 }),
  maxContextTokens: readInteger('DOCUMENT_COMPARISON_MAX_CONTEXT_TOKENS', process.env.DOCUMENT_COMPARISON_MAX_CONTEXT_TOKENS, 3_000, { min: 500, max: 12_000 }),
  maxOutputTokens: readInteger('DOCUMENT_COMPARISON_MAX_OUTPUT_TOKENS', process.env.DOCUMENT_COMPARISON_MAX_OUTPUT_TOKENS, 1_200, { min: 200, max: 3_000 }),
});
export const changeImpactConfig = Object.freeze({
  maxCandidates: readInteger('CHANGE_IMPACT_MAX_CANDIDATES', process.env.CHANGE_IMPACT_MAX_CANDIDATES, 8, { min: 1, max: 30 }),
  maxContextTokens: readInteger('CHANGE_IMPACT_MAX_CONTEXT_TOKENS', process.env.CHANGE_IMPACT_MAX_CONTEXT_TOKENS, 3_000, { min: 500, max: 12_000 }),
  maxOutputTokens: readInteger('CHANGE_IMPACT_MAX_OUTPUT_TOKENS', process.env.CHANGE_IMPACT_MAX_OUTPUT_TOKENS, 1_000, { min: 200, max: 3_000 }),
});
