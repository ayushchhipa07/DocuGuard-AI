import { createHash } from 'node:crypto';
import { QdrantClient } from '@qdrant/js-client-rest';
import { isApiKeyConfigured, vectorStoreConfig } from '../config/env.js';

export const VECTOR_STORE_ERROR_CODES = Object.freeze({
  INVALID_CONFIG: 'VECTOR_STORE_INVALID_CONFIG',
  INVALID_INPUT: 'VECTOR_STORE_INVALID_INPUT',
  DIMENSION_MISMATCH: 'VECTOR_STORE_DIMENSION_MISMATCH',
  UNAVAILABLE: 'VECTOR_STORE_UNAVAILABLE',
  MALFORMED_RESPONSE: 'VECTOR_STORE_MALFORMED_RESPONSE',
});

export class VectorStoreError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = 'VectorStoreError';
    this.code = code;
  }
}

function requireText(value, label) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new VectorStoreError(
      VECTOR_STORE_ERROR_CODES.INVALID_INPUT,
      `${label} is required`,
    );
  }

  return value.trim();
}

function validateVector(vector, expectedSize = null) {
  if (
    !Array.isArray(vector)
    || vector.length === 0
    || vector.some((value) => !Number.isFinite(value))
    || (expectedSize !== null && vector.length !== expectedSize)
  ) {
    throw new VectorStoreError(
      VECTOR_STORE_ERROR_CODES.DIMENSION_MISMATCH,
      'Every embedding must be a non-empty numeric vector with the same dimensions',
    );
  }
}

function formatUuid(bytes) {
  const hex = bytes.toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
}

export function createVectorId(documentId, chunkId) {
  const documentKey = requireText(documentId, 'documentId');
  const chunkKey = requireText(chunkId, 'chunkId');
  const bytes = createHash('sha256')
    .update(`${documentKey}:${chunkKey}`)
    .digest()
    .subarray(0, 16);

  // Mark the deterministic hash as an RFC 4122 version 5 compatible UUID.
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return formatUuid(bytes);
}

function validateConfiguration({ url, collectionName, requestTimeoutMs }) {
  let parsedUrl;

  try {
    parsedUrl = new URL(url);
  } catch {
    throw new VectorStoreError(
      VECTOR_STORE_ERROR_CODES.INVALID_CONFIG,
      'QDRANT_URL must be a valid HTTP or HTTPS URL',
    );
  }

  if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
    throw new VectorStoreError(
      VECTOR_STORE_ERROR_CODES.INVALID_CONFIG,
      'QDRANT_URL must use HTTP or HTTPS',
    );
  }

  if (
    collectionName === 'not-configured'
    || !/^[a-zA-Z0-9_-]{1,255}$/.test(collectionName)
  ) {
    throw new VectorStoreError(
      VECTOR_STORE_ERROR_CODES.INVALID_CONFIG,
      'QDRANT_COLLECTION_NAME must contain only letters, numbers, underscores, or hyphens',
    );
  }

  return { url: parsedUrl.toString(), collectionName, requestTimeoutMs };
}

function toSafeVectorStoreError(error, operation) {
  if (error instanceof VectorStoreError) {
    return error;
  }

  return new VectorStoreError(
    VECTOR_STORE_ERROR_CODES.UNAVAILABLE,
    `Vector storage ${operation} failed`,
    { cause: error },
  );
}

function getExistingVectorConfig(collection) {
  return collection?.config?.params?.vectors;
}

export function createVectorStoreService({
  getUrl = () => vectorStoreConfig.url,
  getApiKey = () => process.env.QDRANT_API_KEY,
  getCollectionName = () => vectorStoreConfig.collectionName,
  getRequestTimeoutMs = () => vectorStoreConfig.requestTimeoutMs,
  createClient = (options) => new QdrantClient(options),
  logger = console,
} = {}) {
  let client;
  let configuration;
  const initializedDimensions = new Set();

  function reportFailure(error, operation) {
    if (!(error instanceof VectorStoreError)) {
      logger.error('Qdrant operation failed', {
        operation,
        errorName: error?.name || 'Error',
        statusCode: Number.isInteger(error?.status) ? error.status : undefined,
      });
    }
  }

  function getConnection() {
    if (!client) {
      configuration = validateConfiguration({
        url: getUrl(),
        collectionName: getCollectionName(),
        requestTimeoutMs: getRequestTimeoutMs(),
      });
      const apiKey = getApiKey();
      client = createClient({
        url: configuration.url,
        ...(isApiKeyConfigured(apiKey) ? { apiKey: apiKey.trim() } : {}),
        timeout: configuration.requestTimeoutMs,
        checkCompatibility: false,
      });
    }

    return { client, configuration };
  }

  async function initializeCollection(vectorSize) {
    if (!Number.isInteger(vectorSize) || vectorSize < 1) {
      throw new VectorStoreError(
        VECTOR_STORE_ERROR_CODES.DIMENSION_MISMATCH,
        'Embedding dimensions must be a positive integer',
      );
    }

    if (initializedDimensions.has(vectorSize)) {
      return;
    }

    const connection = getConnection();

    try {
      const result = await connection.client.collectionExists(
        connection.configuration.collectionName,
      );
      const exists = typeof result === 'boolean' ? result : result?.exists;

      if (!exists) {
        await connection.client.createCollection(
          connection.configuration.collectionName,
          { vectors: { size: vectorSize, distance: 'Cosine' } },
        );
      } else {
        const collection = await connection.client.getCollection(
          connection.configuration.collectionName,
        );
        const vectors = getExistingVectorConfig(collection);

        if (
          !vectors
          || vectors.size !== vectorSize
          || String(vectors.distance).toLowerCase() !== 'cosine'
        ) {
          throw new VectorStoreError(
            VECTOR_STORE_ERROR_CODES.DIMENSION_MISMATCH,
            `Qdrant collection must use ${vectorSize}-dimension cosine vectors`,
          );
        }
      }

      initializedDimensions.add(vectorSize);
    } catch (error) {
      reportFailure(error, 'initialization');
      throw toSafeVectorStoreError(error, 'initialization');
    }
  }

  async function deleteDocumentVectors(documentId) {
    const documentKey = requireText(documentId, 'documentId');
    const connection = getConnection();

    try {
      const result = await connection.client.collectionExists(
        connection.configuration.collectionName,
      );
      const exists = typeof result === 'boolean' ? result : result?.exists;

      if (!exists) {
        return { deleted: false };
      }

      await connection.client.delete(connection.configuration.collectionName, {
        wait: true,
        filter: {
          must: [{ key: 'documentId', match: { value: documentKey } }],
        },
      });
      return { deleted: true };
    } catch (error) {
      reportFailure(error, 'deletion');
      throw toSafeVectorStoreError(error, 'deletion');
    }
  }

  async function upsertDocumentChunks({
    documentId,
    chunks,
    embeddings,
    metadata = {},
  }) {
    const documentKey = requireText(documentId, 'documentId');
    const filename = requireText(metadata.filename, 'filename');

    if (
      !Array.isArray(chunks)
      || chunks.length === 0
      || !Array.isArray(embeddings)
      || chunks.length !== embeddings.length
    ) {
      throw new VectorStoreError(
        VECTOR_STORE_ERROR_CODES.INVALID_INPUT,
        'Chunks and embeddings must be non-empty arrays with matching lengths',
      );
    }

    const vectorSize = embeddings[0]?.length;
    validateVector(embeddings[0]);

    const points = chunks.map((chunk, index) => {
      validateVector(embeddings[index], vectorSize);
      const chunkId = requireText(chunk?.chunkId, 'chunkId');

      if (!Number.isInteger(chunk?.chunkIndex) || chunk.chunkIndex < 0) {
        throw new VectorStoreError(
          VECTOR_STORE_ERROR_CODES.INVALID_INPUT,
          'chunkIndex must be a non-negative integer',
        );
      }

      const payload = {
        documentId: documentKey,
        chunkId,
        chunkIndex: chunk.chunkIndex,
        text: requireText(chunk.text, 'chunk text'),
        filename,
      };

      const page = Number.isInteger(chunk.page) ? chunk.page : chunk.source?.page;
      if (Number.isInteger(page) && page > 0) {
        payload.page = page;
      }
      if (typeof chunk.section === 'string' && chunk.section.trim()) {
        payload.section = chunk.section.trim();
      }
      if (typeof chunk.heading === 'string' && chunk.heading.trim()) {
        payload.heading = chunk.heading.trim();
      }
      if (typeof chunk.subsection === 'string' && chunk.subsection.trim()) {
        payload.subsection = chunk.subsection.trim();
      }
      if (typeof chunk.sourceType === 'string' && chunk.sourceType.trim()) {
        payload.sourceType = chunk.sourceType.trim();
      }
      if (typeof chunk.blockType === 'string' && chunk.blockType.trim()) {
        payload.blockType = chunk.blockType.trim();
      }
      const sheetName = chunk.sheetName || chunk.source?.sheetName;
      if (typeof sheetName === 'string' && sheetName.trim()) {
        payload.sheetName = sheetName.trim();
      }
      for (const field of ['rowStart', 'rowEnd']) {
        const value = chunk[field] ?? chunk.source?.[field];
        if (Number.isInteger(value) && value > 0) payload[field] = value;
      }
      for (const field of ['columnStart', 'columnEnd', 'regionId']) {
        const value = chunk[field] ?? chunk.source?.[field];
        if (typeof value === 'string' && value.trim()) payload[field] = value.trim();
      }
      const headers = (chunk.headers || chunk.source?.headers || [])
        .map((header) => typeof header === 'string' ? header : header?.value)
        .filter((header) => typeof header === 'string' && header.trim())
        .map((header) => header.trim());
      if (headers.length) payload.headers = headers;
      if (Number.isInteger(chunk.approximateTokens) && chunk.approximateTokens >= 0) {
        payload.tokenCount = chunk.approximateTokens;
      }
      if (typeof metadata.userId === 'string' && metadata.userId.trim()) {
        payload.userId = metadata.userId.trim();
      }
      if (typeof metadata.workspaceId === 'string' && metadata.workspaceId.trim()) {
        payload.workspaceId = metadata.workspaceId.trim();
      }

      return {
        id: createVectorId(documentKey, chunkId),
        vector: embeddings[index],
        payload,
      };
    });

    await initializeCollection(vectorSize);
    const connection = getConnection();

    try {
      await connection.client.upsert(connection.configuration.collectionName, {
        wait: true,
        points,
      });

      // Remove only stale points after the new batch succeeds. This preserves
      // the prior index if upsert fails and removes orphaned chunks after a
      // successful reprocess with a different chunk count.
      await connection.client.delete(connection.configuration.collectionName, {
        wait: true,
        filter: {
          must: [{ key: 'documentId', match: { value: documentKey } }],
          must_not: [{ has_id: points.map((point) => point.id) }],
        },
      });
      return { pointCount: points.length, vectorSize };
    } catch (error) {
      reportFailure(error, 'upsert');
      throw toSafeVectorStoreError(error, 'upsert');
    }
  }

  async function searchRelevantChunks({
    queryVector,
    documentIds,
    topK,
    scoreThreshold,
    userId,
    workspaceId,
  }) {
    validateVector(queryVector);

    if (
      !Array.isArray(documentIds)
      || documentIds.length === 0
      || documentIds.length > 25
    ) {
      throw new VectorStoreError(
        VECTOR_STORE_ERROR_CODES.INVALID_INPUT,
        'At least one valid document ID is required for vector search',
      );
    }

    const normalizedDocumentIds = [
      ...new Set(documentIds.map((id) => requireText(id, 'documentId'))),
    ];

    if (!Number.isInteger(topK) || topK < 1 || topK > 40) {
      throw new VectorStoreError(
        VECTOR_STORE_ERROR_CODES.INVALID_INPUT,
        'topK must be an integer between 1 and 40',
      );
    }
    if (!Number.isFinite(scoreThreshold) || scoreThreshold < -1 || scoreThreshold > 1) {
      throw new VectorStoreError(
        VECTOR_STORE_ERROR_CODES.INVALID_INPUT,
        'scoreThreshold must be a number between -1 and 1',
      );
    }

    const must = [{
      key: 'documentId',
      match: { any: normalizedDocumentIds },
    }];
    if (typeof userId === 'string' && userId.trim()) {
      must.push({ key: 'userId', match: { value: userId.trim() } });
    }
    if (typeof workspaceId === 'string' && workspaceId.trim()) {
      must.push({ key: 'workspaceId', match: { value: workspaceId.trim() } });
    }

    const connection = getConnection();
    let result;

    try {
      result = await connection.client.query(
        connection.configuration.collectionName,
        {
          query: queryVector,
          filter: { must },
          limit: topK,
          score_threshold: scoreThreshold,
          with_payload: true,
          with_vector: false,
        },
      );
    } catch (error) {
      reportFailure(error, 'search');
      throw toSafeVectorStoreError(error, 'search');
    }

    if (!Array.isArray(result?.points)) {
      throw new VectorStoreError(
        VECTOR_STORE_ERROR_CODES.MALFORMED_RESPONSE,
        'Vector search returned an unexpected response',
      );
    }

    const uniqueResults = new Map();

    for (const point of result.points) {
      const payload = point?.payload;
      const validPayload = payload
        && typeof payload.documentId === 'string'
        && normalizedDocumentIds.includes(payload.documentId)
        && typeof payload.chunkId === 'string'
        && Number.isInteger(payload.chunkIndex)
        && typeof payload.text === 'string'
        && payload.text.trim()
        && typeof payload.filename === 'string'
        && Number.isFinite(point.score)
        && point.score >= scoreThreshold;

      if (!validPayload) {
        throw new VectorStoreError(
          VECTOR_STORE_ERROR_CODES.MALFORMED_RESPONSE,
          'Vector search returned malformed chunk metadata',
        );
      }

      const chunk = {
        chunkId: payload.chunkId,
        documentId: payload.documentId,
        chunkIndex: payload.chunkIndex,
        text: payload.text.trim(),
        filename: payload.filename,
        score: point.score,
        retrievalType: 'semantic',
        source: {
          page: Number.isInteger(payload.page) && payload.page > 0
            ? payload.page
            : null,
          ...(typeof payload.sheetName === 'string' ? {
            sheetName: payload.sheetName,
            rowStart: Number.isInteger(payload.rowStart) ? payload.rowStart : null,
            rowEnd: Number.isInteger(payload.rowEnd) ? payload.rowEnd : null,
            columnStart: typeof payload.columnStart === 'string' ? payload.columnStart : null,
            columnEnd: typeof payload.columnEnd === 'string' ? payload.columnEnd : null,
            regionId: typeof payload.regionId === 'string' ? payload.regionId : null,
            headers: Array.isArray(payload.headers) ? payload.headers : [],
          } : {}),
        },
      };
      if (typeof payload.section === 'string' && payload.section.trim()) {
        chunk.section = payload.section.trim();
      }
      if (typeof payload.heading === 'string' && payload.heading.trim()) {
        chunk.heading = payload.heading.trim();
      }
      for (const field of ['subsection', 'sourceType', 'blockType']) {
        if (typeof payload[field] === 'string' && payload[field].trim()) {
          chunk[field] = payload[field].trim();
        }
      }
      if (typeof payload.sheetName === 'string' && payload.sheetName.trim()) {
        chunk.sheetName = payload.sheetName.trim();
        chunk.rowStart = Number.isInteger(payload.rowStart) ? payload.rowStart : null;
        chunk.rowEnd = Number.isInteger(payload.rowEnd) ? payload.rowEnd : null;
        chunk.columnStart = typeof payload.columnStart === 'string' ? payload.columnStart : null;
        chunk.columnEnd = typeof payload.columnEnd === 'string' ? payload.columnEnd : null;
        chunk.regionId = typeof payload.regionId === 'string' ? payload.regionId : null;
        chunk.headers = Array.isArray(payload.headers) ? payload.headers : [];
      }
      if (Number.isInteger(payload.tokenCount) && payload.tokenCount >= 0) {
        chunk.approximateTokens = payload.tokenCount;
      }

      const existing = uniqueResults.get(chunk.chunkId);
      if (!existing || chunk.score > existing.score) {
        uniqueResults.set(chunk.chunkId, chunk);
      }
    }

    return [...uniqueResults.values()]
      .sort((left, right) => right.score - left.score)
      .slice(0, topK);
  }

  return {
    initializeCollection,
    upsertDocumentChunks,
    deleteDocumentVectors,
    searchRelevantChunks,
  };
}

const vectorStoreService = createVectorStoreService();

export const initializeVectorCollection =
  vectorStoreService.initializeCollection;
export const upsertDocumentChunks = vectorStoreService.upsertDocumentChunks;
export const deleteDocumentVectors = vectorStoreService.deleteDocumentVectors;
export const searchRelevantChunks = vectorStoreService.searchRelevantChunks;
