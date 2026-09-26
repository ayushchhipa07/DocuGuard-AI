import {
  DOCUMENT_ERROR_CODES,
  DocumentServiceError,
  processUploadedDocument,
  toPublicDocument,
} from '../services/documentService.js';
import {
  deleteDocument,
  saveDocument,
} from '../services/documentRepository.js';
import {
  VectorStoreError,
  deleteDocumentVectors,
} from '../services/vectorStoreService.js';
import { reindexDocuments } from '../services/reindexService.js';

export function createUploadDocumentController({
  processDocument = processUploadedDocument,
} = {}) {
  return async function upload(request, response, next) {
    if (!request.file) {
      return response.status(400).json({
        success: false,
        code: 'MISSING_FILE',
        message: 'A PDF or DOCX file is required in the form field named file',
      });
    }

    try {
      const processedDocument = await processDocument(request.file);
      const document = saveDocument(processedDocument);

      return response.status(200).json({
        success: true,
        document: toPublicDocument(document),
      });
    } catch (error) {
      if (error instanceof DocumentServiceError) {
        const status = {
          [DOCUMENT_ERROR_CODES.INVALID_DOCUMENT]: 400,
          [DOCUMENT_ERROR_CODES.SCANNED_PDF]: 422,
          [DOCUMENT_ERROR_CODES.EXTRACTED_TEXT_TOO_LARGE]: 413,
          [DOCUMENT_ERROR_CODES.EMBEDDING_FAILED]: 502,
          [DOCUMENT_ERROR_CODES.VECTOR_INDEX_FAILED]: 502,
        }[error.code] || 422;

        return response.status(status).json({
          success: false,
          code: error.code,
          message: error.message,
        });
      }

      return next(error);
    }
  };
}

export const uploadDocument = createUploadDocumentController();

export function createRemoveDocumentController({
  deleteStoredDocument = deleteDocument,
  deleteVectors = deleteDocumentVectors,
} = {}) {
  return async function remove(request, response, next) {
    const documentId = request.params.documentId;

    if (
      typeof documentId !== 'string'
      || documentId.trim() === ''
      || documentId.length > 128
    ) {
      return response.status(400).json({
        success: false,
        code: 'INVALID_DOCUMENT_ID',
        message: 'A valid document ID is required',
      });
    }

    try {
      await deleteVectors(documentId);
      deleteStoredDocument(documentId);
      return response.status(204).send();
    } catch (error) {
      if (error instanceof VectorStoreError) {
        return response.status(502).json({
          success: false,
          code: 'VECTOR_DELETE_FAILED',
          message: 'Unable to remove the document vectors',
        });
      }

      return next(error);
    }
  };
}

export const removeDocument = createRemoveDocumentController();

export function createReindexDocumentsController({ reindex = reindexDocuments } = {}) {
  return async function reindexStoredDocuments(request, response, next) {
    const documentIds = request.body?.documentIds;
    if (
      documentIds !== undefined
      && (!Array.isArray(documentIds)
        || documentIds.some((id) => typeof id !== 'string' || !id.trim()))
    ) {
      return response.status(400).json({
        success: false,
        code: 'INVALID_DOCUMENT_IDS',
        message: 'documentIds must be an array of valid document IDs',
      });
    }

    try {
      const documents = await reindex(documentIds);
      return response.status(200).json({ success: true, documents });
    } catch (error) {
      if (error?.message?.includes('not found')) {
        return response.status(404).json({
          success: false,
          code: 'DOCUMENT_NOT_FOUND',
          message: 'One or more documents were not found or have expired',
        });
      }
      return next(error);
    }
  };
}

export const reindexStoredDocuments = createReindexDocumentsController();
