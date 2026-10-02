import * as defaultAiService from '../services/aiService.js';
import { documentConfig, ragConfig } from '../config/env.js';
import { getDocuments as getStoredDocuments } from '../services/documentRepository.js';
import { buildLLMContext, buildLLMContextWithDiagnostics } from '../services/contextBuilder.js';
import { assessEvidenceSufficiency, mapAnswerClaimsToSources, validateAnswerValues } from '../services/answerValidationService.js';
import { createRagTrace } from '../services/ragTraceService.js';
import { classifyAnswerRequest } from '../services/responsePolicyService.js';
import {
  EMBEDDING_ERROR_CODES,
  EmbeddingServiceError,
  generateEmbedding,
} from '../services/embeddingService.js';
import {
  NOT_FOUND_ANSWER,
  UNVERIFIED_ANSWER,
  GREETING_ANSWER,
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
import { sourceFromChunk, sourceIdentity } from '../services/sourceMetadata.js';
import { calculateSpreadsheetAnswer } from '../services/spreadsheetCalculationService.js';
import { logger as defaultLogger } from '../utils/logger.js';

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
  extras = {},
) {
  return response.status(200).json({
    success: true,
    answer,
    grounded,
    sources,
    ...(results ? { results } : {}),
    ...extras,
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

function buildSources(answer, chunks, documents) {
  const documentsById = new Map(
    documents.map((document) => [document.documentId, document]),
  );
  const uniqueSources = new Map();
  const mapping = mapAnswerClaimsToSources(answer, chunks);

  for (const chunk of mapping.supportingChunks) {
    const document = documentsById.get(chunk.documentId);
    const source = sourceFromChunk(chunk, document);
    // Several retrieved chunks can belong to the same visible source. DOCX
    // chunks have no page number, so show the document once. PDF chunks are
    // grouped by page so genuinely different page references remain visible.
    const key = sourceIdentity(source);
    uniqueSources.set(key, source);
  }

  return { sources: [...uniqueSources.values()], mapping };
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
  analyzeQuestion,
  embedQuery,
  searchChunks,
  retrieveLexical,
  rerankCandidates,
  buildContext,
  logger,
  },
) {
  const documentSamples = documents.map((document) => ({
    documentId: document.documentId,
    filename: document.filename,
    sample: (document.chunks || []).slice(0, 2).map((chunk) => chunk.text).join('\n').slice(0, 1_200),
  }));
  const questionAnalysis = analyzeQuestion
    ? await analyzeQuestion(prompt, { conversationHistory, documentSamples })
    : { intent: 'search', standaloneQuestion: buildRetrievalQuery(prompt, conversationHistory), searchTerms: [] };
  const retrievalQuery = [questionAnalysis.standaloneQuestion, ...(questionAnalysis.searchTerms || [])]
    .filter(Boolean).join(' ');
  if (questionAnalysis.intent === 'greeting') {
    return { chunks: [], results: [], trace: null, intent: 'greeting' };
  }
  if (questionAnalysis.intent === 'overview') {
    const overviewResults = retrieveLexical(questionAnalysis, documents, {
      maxChunks: Math.min(ragConfig.rerankTopK, documentConfig.maxContextChunks),
      maxCharacters: documentConfig.maxContextCharacters,
    });
    const contextResult = buildContext === buildLLMContext
      ? buildLLMContextWithDiagnostics(overviewResults)
      : { chunks: buildContext(overviewResults), diagnostics: null };
    return { chunks: contextResult.chunks, results: overviewResults,
      trace: createRagTrace({ query: retrievalQuery, retrievedCandidates: overviewResults,
        rerankedCandidates: overviewResults, selectedContext: contextResult.chunks,
        contextDiagnostics: contextResult.diagnostics || {}, promptMetadata: { intent: 'overview' } }),
      intent: 'overview' };
  }
  const queryVector = await embedQuery(retrievalQuery);
  const semanticChunks = await searchChunks({
    queryVector,
    documentIds,
    topK: ragConfig.semanticTopK,
    scoreThreshold: ragConfig.scoreThreshold,
  });
  const filenames = new Map(
    documents.map((document) => [document.documentId, document.filename]),
  );
  let lexicalChunks = [];
  if (ragConfig.hybridEnabled) {
    try {
      lexicalChunks = retrieveLexical(
        questionAnalysis,
        documents,
        {
          maxChunks: ragConfig.lexicalTopK,
          maxCharacters: documentConfig.maxContextCharacters * 2,
        },
      ).map((chunk) => ({
        ...chunk,
        filename: filenames.get(chunk.documentId) || 'Uploaded document',
      }));
    } catch (error) {
      logger.warn('Lexical retrieval unavailable; continuing with semantic results', {
        errorName: error?.name || 'Error',
      });
    }
  }
  const rerankInput = {
    query: retrievalQuery,
    semanticChunks,
    lexicalChunks,
    limit: Math.min(ragConfig.rerankTopK, ragConfig.hybridFinalTopK),
    semanticWeight: ragConfig.semanticWeight,
    lexicalWeight: ragConfig.lexicalWeight,
  };
  const candidates = rerankCandidates({ ...rerankInput, enabled: false });
  const results = rerankCandidates({ ...rerankInput, enabled: ragConfig.rerankEnabled });
  const contextResult = buildContext === buildLLMContext
    ? buildLLMContextWithDiagnostics(results)
    : { chunks: buildContext(results), diagnostics: null };
  const chunks = contextResult.chunks;
  const trace = createRagTrace({ query: retrievalQuery,
    retrievedCandidates: candidates, rerankedCandidates: results, selectedContext: chunks,
    contextDiagnostics: contextResult.diagnostics || {},
    promptMetadata: { conversationMessageCount: conversationHistory.length } });
  trace.answerability = assessEvidenceSufficiency(retrievalQuery, chunks);

  if (ragConfig.debug) {
    logger.debug('Semantic retrieval completed', {
      query: retrievalQuery,
      topK: ragConfig.topK,
      resultCount: results.length,
      documentIds,
      scores: results.map((result) => ({
        semantic: result.semanticScore,
        lexical: result.lexicalScore,
        hybrid: result.hybridScore,
      })),
    });
  }

  return { chunks, results, trace, intent: questionAnalysis.intent };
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
  calculateSpreadsheet = calculateSpreadsheetAnswer,
  logger = defaultLogger,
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
      const requestLogger = request.log;
      const calculated = calculateSpreadsheet(prompt.trim(), documents);
      if (calculated) {
        requestLogger?.info('ai.answer_completed', {
          mode: 'deterministic_spreadsheet',
          calculationType: calculated.calculation?.type || null,
          documentCount: documents.length,
          sourceCount: calculated.sources?.length || 0,
        });
        return documentAnswer(response, calculated.answer, true, calculated.sources,
          undefined, { calculation: calculated.calculation });
      }
      const { chunks, trace, intent } = await retrieveSemanticContext(
        prompt.trim(),
        documentIds,
        documents,
        conversationHistory,
        { analyzeQuestion: aiService.analyzeQuestion?.bind(aiService), embedQuery, searchChunks, retrieveLexical, rerankCandidates, buildContext, logger },
      );

      requestLogger?.info('ai.retrieval_completed', {
        mode: 'standard',
        intent,
        documentCount: documents.length,
        contextChunkCount: chunks.length,
      });

      if (intent === 'greeting') return documentAnswer(response, GREETING_ANSWER, true, []);

      if (chunks.length === 0) {
        requestLogger?.info('ai.answer_not_found', { reasonCode: 'NO_RELEVANT_CONTEXT' });
        return documentAnswer(response, NOT_FOUND_ANSWER, false, [], []);
      }

      const result = await aiService.generateResponse(prompt, {
        chunks,
        conversationHistory,
        responseProfile: classifyAnswerRequest(prompt),
      });
      const grounding = assessAnswer(result.answer, chunks);
      const valueValidation = validateAnswerValues(result.answer, chunks);
      const sourceResult = buildSources(result.answer, chunks, documents);

      if (!grounding.grounded || !valueValidation.valid) {
        requestLogger?.warn('ai.answer_validation_failed', {
          reasonCodes: [
            ...(!grounding.grounded ? ['GROUNDING_FAILED'] : []),
            ...(!valueValidation.valid ? ['EXACT_VALUE_FAILED'] : []),
          ],
          groundingCoverage: grounding.coverage,
          unsupportedNumberCount: grounding.unsupportedNumbers?.length || 0,
          unsupportedNamedTermCount: grounding.unsupportedCapitalizedTerms?.length || 0,
          unsupportedValueCount: valueValidation.unsupportedValues?.length || 0,
          citationComplete: sourceResult.mapping.complete,
          contextChunkCount: chunks.length,
          answerCharacters: result.answer.length,
        });
        return documentAnswer(response, UNVERIFIED_ANSWER);
      }

      requestLogger?.info('ai.answer_completed', {
        mode: 'rag',
        documentCount: documents.length,
        contextChunkCount: chunks.length,
        sourceCount: sourceResult.sources.length,
        answerCharacters: result.answer.length,
      });
      if (ragConfig.debug) logger.debug('RAG answer trace', {
        ...trace, generatedAnswer: result.answer, returnedSources: sourceResult.sources,
        validation: { grounding, values: valueValidation, citationComplete: sourceResult.mapping.complete },
      });

      return documentAnswer(
        response,
        result.answer,
        true,
        sourceResult.sources,
      );
    } catch (error) {
      const mappedError = mapRetrievalError(error) || mapServiceError(error);
      request.log?.error('ai.request_failed', {
        mode: 'standard',
        error,
        mappedCode: mappedError?.code || null,
        mappedStatus: mappedError?.status || 500,
      });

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
  calculateSpreadsheet = calculateSpreadsheetAnswer,
  logger = defaultLogger,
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
      const requestLogger = request.log;
      const calculated = calculateSpreadsheet(prompt.trim(), documents);
      if (calculated) {
        beginEventStream(response);
        writeStreamEvent(response, { type: 'text', content: calculated.answer });
        writeStreamEvent(response, { type: 'done', grounded: true,
          sources: calculated.sources, calculation: calculated.calculation });
        requestLogger?.info('ai.answer_completed', {
          mode: 'deterministic_spreadsheet_stream',
          calculationType: calculated.calculation?.type || null,
          documentCount: documents.length,
          sourceCount: calculated.sources?.length || 0,
        });
        response.end();
        return undefined;
      }
      const { chunks, trace, intent } = await retrieveSemanticContext(
        prompt.trim(),
        documentIds,
        documents,
        conversationHistory,
        { analyzeQuestion: aiService.analyzeQuestion?.bind(aiService), embedQuery, searchChunks, retrieveLexical, rerankCandidates, buildContext, logger },
      );

      requestLogger?.info('ai.retrieval_completed', {
        mode: 'stream',
        intent,
        documentCount: documents.length,
        contextChunkCount: chunks.length,
      });

      if (abortController.signal.aborted) return undefined;

      if (intent === 'greeting') {
        beginEventStream(response); endControlledStream(response, GREETING_ANSWER); return undefined;
      }

      if (chunks.length === 0) {
        beginEventStream(response);
        endControlledStream(response, NOT_FOUND_ANSWER);
        requestLogger?.info('ai.answer_not_found', { reasonCode: 'NO_RELEVANT_CONTEXT' });
        return undefined;
      }

      beginEventStream(response);
      let answer = '';
      const responseProfile = classifyAnswerRequest(prompt);
      const generationStartedAt = Date.now();

      for await (const delta of aiService.streamResponse(prompt, {
        chunks,
        conversationHistory,
        responseProfile,
        signal: abortController.signal,
      })) {
        answer += delta;
        writeStreamEvent(response, { type: 'text', content: delta });
      }

      if (abortController.signal.aborted) return undefined;

      const grounding = assessAnswer(answer, chunks);
      const valueValidation = validateAnswerValues(answer, chunks);
      const sourceResult = buildSources(answer, chunks, documents);

      if (!answer.trim() || !grounding.grounded || !valueValidation.valid) {
        // Replace streamed draft text when the final grounding check cannot
        // verify it. This keeps the completed answer document-only.
        writeStreamEvent(response, { type: 'replace', content: UNVERIFIED_ANSWER });
        writeStreamEvent(response, { type: 'done', grounded: false, sources: [],
          reasonCode: 'ANSWER_VALIDATION_FAILED' });
        requestLogger?.warn('ai.answer_validation_failed', {
          reasonCodes: [
            ...(!answer.trim() ? ['EMPTY_ANSWER'] : []),
            ...(!grounding.grounded ? ['GROUNDING_FAILED'] : []),
            ...(!valueValidation.valid ? ['EXACT_VALUE_FAILED'] : []),
          ],
          groundingCoverage: grounding.coverage,
          unsupportedNumberCount: grounding.unsupportedNumbers?.length || 0,
          unsupportedNamedTermCount: grounding.unsupportedCapitalizedTerms?.length || 0,
          unsupportedValueCount: valueValidation.unsupportedValues?.length || 0,
          citationComplete: sourceResult.mapping.complete,
          contextChunkCount: chunks.length,
          answerCharacters: answer.length,
          generationTimeMs: Date.now() - generationStartedAt,
        });
      } else {
        requestLogger?.info('ai.answer_completed', {
          mode: 'rag_stream',
          documentCount: documents.length,
          contextChunkCount: chunks.length,
          sourceCount: sourceResult.sources.length,
          answerCharacters: answer.length,
          generationTimeMs: Date.now() - generationStartedAt,
        });
        if (ragConfig.debug) logger.debug('RAG streaming answer trace', {
          ...trace, generatedAnswer: answer, returnedSources: sourceResult.sources,
          validation: { grounding, values: valueValidation, citationComplete: sourceResult.mapping.complete },
          generationMetrics: { answerCharacters: answer.length, approximateOutputTokens: Math.ceil(answer.length / 4),
            contextChunks: chunks.length, generationTimeMs: Date.now() - generationStartedAt,
            maxOutputTokens: responseProfile.maxOutputTokens, responseType: responseProfile.type, llmCalls: 1 },
        });
        writeStreamEvent(response, {
          type: 'done',
          grounded: true,
          sources: sourceResult.sources,
        });
      }

      response.end();
      return undefined;
    } catch (error) {
      if (abortController.signal.aborted || error?.name === 'AbortError') {
        request.log?.info('ai.request_aborted', { mode: 'stream' });
        if (!response.writableEnded && !response.destroyed) response.end();
        return undefined;
      }

      const mappedError = mapRetrievalError(error) || mapServiceError(error);
      request.log?.error('ai.request_failed', {
        mode: 'stream',
        error,
        mappedCode: mappedError?.code || null,
        mappedStatus: mappedError?.status || 500,
        headersSent: response.headersSent,
      });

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
