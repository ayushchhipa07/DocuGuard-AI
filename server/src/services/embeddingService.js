import OpenAI from 'openai';
import { aiConfig, embeddingConfig, isApiKeyConfigured } from '../config/env.js';

export const EMBEDDING_ERROR_CODES = Object.freeze({
  INVALID_INPUT: 'INVALID_EMBEDDING_INPUT',
  MISSING_API_KEY: 'MISSING_EMBEDDING_API_KEY',
  MISSING_MODEL: 'MISSING_EMBEDDING_MODEL',
  RATE_LIMITED: 'EMBEDDING_RATE_LIMITED',
  TIMEOUT: 'EMBEDDING_TIMEOUT',
  API_FAILURE: 'EMBEDDING_API_FAILURE',
  MALFORMED_RESPONSE: 'MALFORMED_EMBEDDING_RESPONSE',
});

export class EmbeddingServiceError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = 'EmbeddingServiceError';
    this.code = code;
  }
}

function createOpenAiClient(apiKey) {
  return new OpenAI({
    apiKey,
    maxRetries: aiConfig.maxRetries,
    timeout: aiConfig.requestTimeoutMs,
  });
}

function isConfiguredModel(model) {
  if (typeof model !== 'string' || model.trim() === '') return false;
  return !['placeholder-model', 'your_model_here', 'not-configured'].includes(
    model.trim().toLowerCase(),
  );
}

function validateTexts(texts) {
  if (!Array.isArray(texts) || texts.length === 0) {
    throw new EmbeddingServiceError(
      EMBEDDING_ERROR_CODES.INVALID_INPUT,
      'At least one non-empty text value is required',
    );
  }

  if (texts.some((text) => typeof text !== 'string' || text.trim() === '')) {
    throw new EmbeddingServiceError(
      EMBEDDING_ERROR_CODES.INVALID_INPUT,
      'Embedding inputs must be non-empty strings',
    );
  }

  return texts.map((text) => text.trim());
}

function classifyProviderError(error) {
  if (
    error?.status === 429
    || error?.name === 'RateLimitError'
    || error?.code === 'rate_limit_exceeded'
  ) {
    return EMBEDDING_ERROR_CODES.RATE_LIMITED;
  }

  if (
    error?.name === 'APIConnectionTimeoutError'
    || error?.code === 'ETIMEDOUT'
    || error?.code === 'ECONNABORTED'
  ) {
    return EMBEDDING_ERROR_CODES.TIMEOUT;
  }

  return EMBEDDING_ERROR_CODES.API_FAILURE;
}

function parseEmbeddingBatch(response, expectedCount) {
  if (!Array.isArray(response?.data) || response.data.length !== expectedCount) {
    throw new EmbeddingServiceError(
      EMBEDDING_ERROR_CODES.MALFORMED_RESPONSE,
      'The embedding provider returned an unexpected result count',
    );
  }

  const vectorsByIndex = new Map();

  for (const item of response.data) {
    const validIndex = Number.isInteger(item?.index)
      && item.index >= 0
      && item.index < expectedCount;
    const validVector = Array.isArray(item?.embedding)
      && item.embedding.length > 0
      && item.embedding.every(Number.isFinite);

    if (!validIndex || !validVector || vectorsByIndex.has(item.index)) {
      throw new EmbeddingServiceError(
        EMBEDDING_ERROR_CODES.MALFORMED_RESPONSE,
        'The embedding provider returned malformed vector data',
      );
    }

    vectorsByIndex.set(item.index, item.embedding);
  }

  const vectors = Array.from(
    { length: expectedCount },
    (_, index) => vectorsByIndex.get(index),
  );
  const dimensions = vectors[0]?.length;

  if (!dimensions || vectors.some((vector) => vector?.length !== dimensions)) {
    throw new EmbeddingServiceError(
      EMBEDDING_ERROR_CODES.MALFORMED_RESPONSE,
      'The embedding provider returned inconsistent vector dimensions',
    );
  }

  return vectors;
}

export function createEmbeddingService({
  getApiKey = () => process.env.OPENAI_API_KEY,
  getModel = () => embeddingConfig.model,
  getBatchSize = () => embeddingConfig.batchSize,
  createClient = createOpenAiClient,
} = {}) {
  let client;

  function getConfiguredClient() {
    const apiKey = getApiKey()?.trim();

    if (!isApiKeyConfigured(apiKey)) {
      throw new EmbeddingServiceError(
        EMBEDDING_ERROR_CODES.MISSING_API_KEY,
        'Embedding API credentials are not configured',
      );
    }

    const model = getModel()?.trim();

    if (!isConfiguredModel(model)) {
      throw new EmbeddingServiceError(
        EMBEDDING_ERROR_CODES.MISSING_MODEL,
        'Embedding model is not configured',
      );
    }

    client ??= createClient(apiKey);
    return { client, model };
  }

  async function generateEmbeddings(texts) {
    const normalizedTexts = validateTexts(texts);
    const configured = getConfiguredClient();
    const batchSize = getBatchSize();
    const embeddings = [];

    for (let start = 0; start < normalizedTexts.length; start += batchSize) {
      const batch = normalizedTexts.slice(start, start + batchSize);

      try {
        const response = await configured.client.embeddings.create({
          model: configured.model,
          input: batch,
          encoding_format: 'float',
        });
        embeddings.push(...parseEmbeddingBatch(response, batch.length));
      } catch (error) {
        if (error instanceof EmbeddingServiceError) throw error;

        const code = classifyProviderError(error);
        const message = {
          [EMBEDDING_ERROR_CODES.RATE_LIMITED]: 'Embedding provider rate limit reached',
          [EMBEDDING_ERROR_CODES.TIMEOUT]: 'Embedding provider request timed out',
          [EMBEDDING_ERROR_CODES.API_FAILURE]: 'Embedding provider request failed',
        }[code];
        throw new EmbeddingServiceError(code, message, { cause: error });
      }
    }

    return embeddings;
  }

  async function generateEmbedding(text) {
    const [embedding] = await generateEmbeddings([text]);
    return embedding;
  }

  async function embedChunks(chunks) {
    if (!Array.isArray(chunks) || chunks.length === 0) {
      throw new EmbeddingServiceError(
        EMBEDDING_ERROR_CODES.INVALID_INPUT,
        'At least one document chunk is required',
      );
    }

    const texts = validateTexts(chunks.map((chunk) => chunk?.text));
    const uniqueTexts = [...new Set(texts)];
    const uniqueEmbeddings = await generateEmbeddings(uniqueTexts);
    const embeddingByText = new Map(
      uniqueTexts.map((text, index) => [text, uniqueEmbeddings[index]]),
    );

    return chunks.map((chunk, index) => ({
      ...chunk,
      embedding: embeddingByText.get(texts[index]),
    }));
  }

  return {
    generateEmbedding,
    generateEmbeddings,
    embedChunks,
  };
}

const defaultEmbeddingService = createEmbeddingService();

export const generateEmbedding = defaultEmbeddingService.generateEmbedding;
export const generateEmbeddings = defaultEmbeddingService.generateEmbeddings;
export const embedDocumentChunks = defaultEmbeddingService.embedChunks;
