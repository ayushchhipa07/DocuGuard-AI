import * as defaultAiService from '../services/aiService.js';
import { documentConfig, ragConfig } from '../config/env.js';
import { getDocuments as getStoredDocuments } from '../services/documentRepository.js';
import { buildLLMContext } from '../services/contextBuilder.js';
import {
  EMBEDDING_ERROR_CODES,
  EmbeddingServiceError,
  generateEmbedding,
} from '../services/embeddingService.js';
import {
  NOT_FOUND_ANSWER,
  assessGrounding,
} from '../services/groundingService.js';
import {
  normalizeQuestion,
} from '../services/questionNormalizer.js';
import { retrieveRelevantChunks } from '../services/retrievalService.js';
import {
  buildRetrievalQuery,
  rerankHybridCandidates,
} from '../services/rerankingService.js';
import {
  VECTOR_STORE_ERROR_CODES,
  VectorStoreError,
  searchRelevantChunks,
} from '../services/vectorStoreService.js';

const MAX_PROMPT_LENGTH = 4_000;
const MAX_HISTORY_MESSAGE_LENGTH = 4_000;

const serviceErrorResponses = {
  [defaultAiService.AI_ERROR_CODES.MISSING_API_KEY]: {
    status: 503,
    message: 'The AI service is not configured on the server',
  },
  [defaultAiService.AI_ERROR_CODES.MISSING_MODEL]: {
    status: 503,
    message: 'The AI service is not configured on the server',
  },
  [defaultAiService.AI_ERROR_CODES.RATE_LIMITED]: {
    status: 429,
    message: 'The AI service is busy. Please try again shortly',
  },
  [defaultAiService.AI_ERROR_CODES.TIMEOUT]: {
    status: 504,
    message: 'The AI service took too long to respond. Please try again',
  },
  [defaultAiService.AI_ERROR_CODES.API_FAILURE]: {
    status: 502,
    message: 'The AI service could not complete the request',
  },
  [defaultAiService.AI_ERROR_CODES.UNEXPECTED_RESPONSE]: {
    status: 502,
    message: 'The AI service returned an unexpected response',
  },
};

const retrievalErrorResponses = {
  [EMBEDDING_ERROR_CODES.MISSING_API_KEY]: {
    status: 503, code: 'RETRIEVAL_NOT_CONFIGURED',
    message: 'Document search is not configured on the server',
  },
  [EMBEDDING_ERROR_CODES.MISSING_MODEL]: {
    status: 503, code: 'RETRIEVAL_NOT_CONFIGURED',
    message: 'Document search is not configured on the server',
  },
  [EMBEDDING_ERROR_CODES.RATE_LIMITED]: {
    status: 429, code: 'RETRIEVAL_RATE_LIMITED',
    message: 'Document search is busy. Please try again shortly',
  },
  [EMBEDDING_ERROR_CODES.TIMEOUT]: {
    status: 504, code: 'RETRIEVAL_TIMEOUT',
    message: 'Document search took too long. Please try again',
  },
  [EMBEDDING_ERROR_CODES.API_FAILURE]: {
    status: 502, code: 'RETRIEVAL_EMBEDDING_FAILED',
    message: 'The question could not be prepared for document search',
  },
  [EMBEDDING_ERROR_CODES.MALFORMED_RESPONSE]: {
    status: 502, code: 'RETRIEVAL_EMBEDDING_FAILED',
    message: 'The question could not be prepared for document search',
  },
  [VECTOR_STORE_ERROR_CODES.UNAVAILABLE]: {
    status: 503, code: 'RETRIEVAL_UNAVAILABLE',
    message: 'Document search is temporarily unavailable',
  },
  [VECTOR_STORE_ERROR_CODES.MALFORMED_RESPONSE]: {
    status: 502, code: 'RETRIEVAL_FAILED',
    message: 'Document search returned an unexpected response',
  },
};

function errorResponse(response, status, code, message) {
  return response.status(status).json({ success: false, code, message });
}

function documentAnswer(
  response,
  answer,
  grounded = false,
  sources = [],
  results,
) {
  return response.status(200).json({
    success: true,
    answer,
    grounded,
    sources,
    ...(results ? { results } : {}),
  });
}

function normalizeConversationHistory(history) {
  if (history === undefined) {
    return [];
  }

  if (!Array.isArray(history)) {
    return null;
  }

  const isValid = history.every(
    (message) =>
      message &&
      ['user', 'assistant'].includes(message.role) &&
      typeof message.content === 'string' &&
      message.content.trim().length > 0 &&
      message.content.length <= MAX_HISTORY_MESSAGE_LENGTH,
  );

  if (!isValid) {
    return null;
  }

  const boundedHistory =
    documentConfig.maxConversationMessages === 0
      ? []
      : history.slice(-documentConfig.maxConversationMessages);

  return boundedHistory.map((message) => ({
    role: message.role,
    content: message.content.trim(),
  }));
}

function normalizeDocumentIds(body) {
  const ids = Array.isArray(body?.documentIds)
    ? body.documentIds
    : body?.documentId
      ? [body.documentId]
      : [];

  if (
    ids.length === 0 ||
    ids.length > documentConfig.maxDocumentsPerQuery ||
    ids.some(
      (documentId) =>
        typeof documentId !== 'string' ||
        documentId.trim() === '' ||
        documentId.length > 128,
    )
  ) {
    return null;
  }

  return [...new Set(ids.map((documentId) => documentId.trim()))];
}

function buildSources(chunks, documents) {
  const documentsById = new Map(
    documents.map((document) => [document.documentId, document]),
  );
  const uniqueSources = new Map();

  for (const chunk of chunks) {
    const document = documentsById.get(chunk.documentId);
    const source = {
      documentId: chunk.documentId,
      filename: document?.filename || 'Uploaded document',
      chunkId: chunk.chunkId,
      page: chunk.source?.page ?? null,
      section: chunk.section || chunk.heading || null,
      excerpt: chunk.text.slice(0, 320),
    };
    // Several retrieved chunks can belong to the same visible source. DOCX
    // chunks have no page number, so show the document once. PDF chunks are
    // grouped by page so genuinely different page references remain visible.
    const key = `${source.documentId}:${source.page ?? 'document'}:${source.section ?? ''}`;
    uniqueSources.set(key, source);
  }

  return [...uniqueSources.values()];
}

function beginEventStream(response) {
  response.status(200);
  response.set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  response.flushHeaders?.();
}

function writeStreamEvent(response, event) {
  if (!response.destroyed && !response.writableEnded) {
    response.write(`data: ${JSON.stringify(event)}\n\n`);
    response.flush?.();
  }
}

function endControlledStream(response, answer) {
  writeStreamEvent(response, { type: 'text', content: answer });
  writeStreamEvent(response, {
    type: 'done',
    grounded: false,
    sources: [],
  });
  response.end();
}

function mapServiceError(error) {
  if (error instanceof defaultAiService.AiServiceError) {
    return serviceErrorResponses[error.code] ? {
      ...serviceErrorResponses[error.code],
      code: error.code,
    } : null;
  }

  return null;
}

function mapRetrievalError(error) {
  if (error instanceof EmbeddingServiceError || error instanceof VectorStoreError) {
    const mapped = retrievalErrorResponses[error.code];
    return mapped ? { ...mapped } : {
      status: 502,
      code: 'RETRIEVAL_FAILED',
      message: 'Document search could not complete the request',
    };
  }

  return null;
}

async function retrieveSemanticContext(
  prompt,
  documentIds,
  documents,
  conversationHistory,
  {
  embedQuery,
  searchChunks,
  retrieveLexical,
  rerankCandidates,
  buildContext,
  logger,
  },
) {
  const retrievalQuery = buildRetrievalQuery(prompt, conversationHistory);
  const queryVector = await embedQuery(retrievalQuery);
  const semanticChunks = await searchChunks({
    queryVector,
    documentIds,
    topK: ragConfig.candidateK,
    scoreThreshold: ragConfig.scoreThreshold,
  });
  const filenames = new Map(
    documents.map((document) => [document.documentId, document.filename]),
  );
  const lexicalChunks = ragConfig.hybridEnabled
    ? retrieveLexical(
      { intent: 'search', standaloneQuestion: retrievalQuery, searchTerms: [] },
      documents,
      {
        maxChunks: ragConfig.candidateK,
        maxCharacters: documentConfig.maxContextCharacters * 2,
      },
    ).map((chunk) => ({
      ...chunk,
      filename: filenames.get(chunk.documentId) || 'Uploaded document',
    }))
    : [];
  const results = rerankCandidates({
    semanticChunks,
    lexicalChunks,
    limit: ragConfig.rerankTopK,
    enabled: ragConfig.rerankEnabled,
  });
  const chunks = buildContext(results);

  if (ragConfig.debug) {
    logger.debug('Semantic retrieval completed', {
      query: retrievalQuery,
      topK: ragConfig.topK,
      resultCount: results.length,
      documentIds,
      scores: results.map((result) => result.score),
    });
  }

  return { chunks, results };
}

export function createChatController({
  aiService = defaultAiService,
  getDocuments = getStoredDocuments,
  embedQuery = generateEmbedding,
  searchChunks = searchRelevantChunks,
  retrieveLexical = retrieveRelevantChunks,
  rerankCandidates = rerankHybridCandidates,
  buildContext = buildLLMContext,
  assessAnswer = assessGrounding,
  logger = console,
} = {}) {
  return async function chat(request, response, next) {
    const prompt = request.body?.prompt;
    const documentIds = normalizeDocumentIds(request.body);
    const conversationHistory = normalizeConversationHistory(request.body?.history);

    if (typeof prompt !== 'string' || normalizeQuestion(prompt) === '') {
      return errorResponse(
        response,
        400,
        'INVALID_QUESTION',
        'Question is required and must be a non-empty string',
      );
    }

    if (prompt.length > MAX_PROMPT_LENGTH) {
      return errorResponse(
        response,
        413,
        'QUESTION_TOO_LARGE',
        `Question must not exceed ${MAX_PROMPT_LENGTH} characters`,
      );
    }

    if (!documentIds) {
      return errorResponse(
        response,
        400,
        'MISSING_DOCUMENT_CONTEXT',
        `Provide between 1 and ${documentConfig.maxDocumentsPerQuery} valid document IDs`,
      );
    }

    if (conversationHistory === null) {
      return errorResponse(
        response,
        400,
        'INVALID_CONVERSATION_HISTORY',
        'Conversation history contains an invalid message',
      );
    }

    const documents = getDocuments(documentIds);

    if (documents.some((document) => !document)) {
      return errorResponse(
        response,
        404,
        'DOCUMENT_NOT_FOUND',
        'One or more documents were not found or have expired. Upload them again',
      );
    }

    try {
      const { chunks } = await retrieveSemanticContext(
        prompt.trim(),
        documentIds,
        documents,
        conversationHistory,
        { embedQuery, searchChunks, retrieveLexical, rerankCandidates, buildContext, logger },
      );

      if (chunks.length === 0) {
        return documentAnswer(response, NOT_FOUND_ANSWER, false, [], []);
      }

      const result = await aiService.generateResponse(prompt, {
        chunks,
        conversationHistory,
      });
      const grounding = assessAnswer(result.answer, chunks);

      if (!grounding.grounded) {
        return documentAnswer(response, NOT_FOUND_ANSWER);
      }

      return documentAnswer(
        response,
        result.answer,
        true,
        buildSources(chunks, documents),
      );
    } catch (error) {
      const mappedError = mapRetrievalError(error) || mapServiceError(error);

      if (mappedError) {
        return errorResponse(
          response,
          mappedError.status,
          mappedError.code,
          mappedError.message,
        );
      }

      return next(error);
    }
  };
}

export const chat = createChatController();

export function createStreamChatController({
  aiService = defaultAiService,
  getDocuments = getStoredDocuments,
  embedQuery = generateEmbedding,
  searchChunks = searchRelevantChunks,
  retrieveLexical = retrieveRelevantChunks,
  rerankCandidates = rerankHybridCandidates,
  buildContext = buildLLMContext,
  assessAnswer = assessGrounding,
  logger = console,
} = {}) {
  return async function streamChat(request, response, next) {
    const prompt = request.body?.prompt;
    const documentIds = normalizeDocumentIds(request.body);
    const conversationHistory = normalizeConversationHistory(request.body?.history);

    if (typeof prompt !== 'string' || normalizeQuestion(prompt) === '') {
      return errorResponse(
        response,
        400,
        'INVALID_QUESTION',
        'Question is required and must be a non-empty string',
      );
    }

    if (prompt.length > MAX_PROMPT_LENGTH) {
      return errorResponse(
        response,
        413,
        'QUESTION_TOO_LARGE',
        `Question must not exceed ${MAX_PROMPT_LENGTH} characters`,
      );
    }

    if (!documentIds) {
      return errorResponse(
        response,
        400,
        'MISSING_DOCUMENT_CONTEXT',
        `Provide between 1 and ${documentConfig.maxDocumentsPerQuery} valid document IDs`,
      );
    }

    if (conversationHistory === null) {
      return errorResponse(
        response,
        400,
        'INVALID_CONVERSATION_HISTORY',
        'Conversation history contains an invalid message',
      );
    }

    const documents = getDocuments(documentIds);

    if (documents.some((document) => !document)) {
      return errorResponse(
        response,
        404,
        'DOCUMENT_NOT_FOUND',
        'One or more documents were not found or have expired. Upload them again',
      );
    }

    const abortController = new AbortController();
    const abortProviderRequest = () => abortController.abort();
    request.once?.('aborted', abortProviderRequest);
    response.once?.('close', () => {
      if (!response.writableEnded) abortProviderRequest();
    });

    try {
      const { chunks } = await retrieveSemanticContext(
        prompt.trim(),
        documentIds,
        documents,
        conversationHistory,
        { embedQuery, searchChunks, retrieveLexical, rerankCandidates, buildContext, logger },
      );

      if (abortController.signal.aborted) return undefined;

      if (chunks.length === 0) {
        beginEventStream(response);
        endControlledStream(response, NOT_FOUND_ANSWER);
        return undefined;
      }

      beginEventStream(response);
      let answer = '';

      for await (const delta of aiService.streamResponse(prompt, {
        chunks,
        conversationHistory,
        signal: abortController.signal,
      })) {
        answer += delta;
        writeStreamEvent(response, { type: 'text', content: delta });
      }

      if (abortController.signal.aborted) return undefined;

      const grounding = assessAnswer(answer, chunks);

      if (!answer.trim() || !grounding.grounded) {
        // Replace streamed draft text when the final grounding check cannot
        // verify it. This keeps the completed answer document-only.
        writeStreamEvent(response, { type: 'replace', content: NOT_FOUND_ANSWER });
        writeStreamEvent(response, { type: 'done', grounded: false, sources: [] });
      } else {
        writeStreamEvent(response, {
          type: 'done',
          grounded: true,
          sources: buildSources(chunks, documents),
        });
      }

      response.end();
      return undefined;
    } catch (error) {
      if (abortController.signal.aborted || error?.name === 'AbortError') {
        if (!response.writableEnded && !response.destroyed) response.end();
        return undefined;
      }

      const mappedError = mapRetrievalError(error) || mapServiceError(error);

      if (!response.headersSent) {
        if (mappedError) {
          return errorResponse(
            response,
            mappedError.status,
            mappedError.code,
            mappedError.message,
          );
        }

        return next(error);
      }

      writeStreamEvent(response, {
        type: 'error',
        code: mappedError?.code || 'STREAM_FAILED',
        message: mappedError?.message || 'The answer stream was interrupted. Please try again',
      });
      response.end();
      return undefined;
    }
  };
}

export const streamChat = createStreamChatController();
