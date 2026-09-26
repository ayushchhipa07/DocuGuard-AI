import { embedDocumentChunks } from './embeddingService.js';
import { getDocument, listDocuments, saveDocument } from './documentRepository.js';
import { upsertDocumentChunks } from './vectorStoreService.js';

export async function reindexDocuments(
  documentIds,
  {
    getStoredDocument = getDocument,
    getAllDocuments = listDocuments,
    embedChunks = embedDocumentChunks,
    indexChunks = upsertDocumentChunks,
    persistDocument = saveDocument,
  } = {},
) {
  const selectedDocuments = Array.isArray(documentIds) && documentIds.length
    ? [...new Set(documentIds)].map(getStoredDocument)
    : getAllDocuments();

  if (selectedDocuments.some((document) => !document)) {
    throw new Error('One or more documents were not found or have expired');
  }

  const results = [];
  for (const document of selectedDocuments) {
    const embeddedChunks = await embedChunks(document.chunks);
    const indexResult = await indexChunks({
      documentId: document.documentId,
      chunks: embeddedChunks,
      embeddings: embeddedChunks.map((chunk) => chunk.embedding),
      metadata: { filename: document.filename },
    });
    const updated = persistDocument({
      ...document,
      embeddingDimensions: embeddedChunks[0]?.embedding.length || 0,
      embeddedChunkCount: embeddedChunks.length,
      indexedChunkCount: indexResult.pointCount,
      reindexedAt: new Date().toISOString(),
    });

    results.push({
      documentId: updated.documentId,
      filename: updated.filename,
      chunkCount: updated.chunkCount,
      indexedChunkCount: updated.indexedChunkCount,
      reindexedAt: updated.reindexedAt,
    });
  }

  return results;
}
