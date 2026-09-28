function safeChunk(chunk) {
  return {
    documentId: chunk.documentId,
    chunkId: chunk.chunkId,
    filename: chunk.filename || null,
    page: chunk.source?.page ?? null,
    heading: chunk.heading || null,
    section: chunk.section || null,
    subsection: chunk.subsection || null,
    text: chunk.text,
    scores: {
      semantic: chunk.semanticScore ?? null,
      lexical: chunk.lexicalScore ?? null,
      hybrid: chunk.hybridScore ?? null,
      rerank: chunk.rerankScore ?? null,
    },
  };
}

export function createRagTrace({ query, retrievedCandidates = [], rerankedCandidates = [],
  selectedContext = [], contextDiagnostics = {}, promptMetadata = {}, generatedAnswer = null,
  returnedSources = [] }) {
  return {
    query,
    retrievedCandidates: retrievedCandidates.map(safeChunk),
    rerankedCandidates: rerankedCandidates.map(safeChunk),
    selectedContext: selectedContext.map(safeChunk),
    contextTokenCount: contextDiagnostics.tokenCount
      ?? selectedContext.reduce((sum, chunk) => sum
        + (chunk.approximateTokens || Math.ceil(chunk.text.length / 4)), 0),
    contextDiagnostics,
    promptMetadata: {
      contextBlockCount: selectedContext.length,
      conversationMessageCount: promptMetadata.conversationMessageCount || 0,
      model: promptMetadata.model || null,
    },
    generatedAnswer,
    returnedSources,
  };
}
