import {
  DOCUMENT_ERROR_CODES,
  DocumentServiceError,
  identifyUploadedDocument,
  processUploadedDocument,
  toPublicDocument,
} from '../services/documentService.js';
import {
  deleteDocument,
  getDocument,
  getDocumentInsights,
  getStructuredExtraction,
  getDocumentComparison,
  getImpactAnalysis,
  saveDocument,
  saveDocumentInsights,
  saveStructuredExtraction,
  saveDocumentComparison,
  saveImpactAnalysis,
} from '../services/documentRepository.js';
import { DocumentInsightError, generateDocumentInsights } from '../services/documentInsightService.js';
import { AI_ERROR_CODES, AiServiceError } from '../services/aiService.js';
import { StructuredExtractionError, extractStructuredDocument } from '../services/structuredExtractionService.js';
import { COMPARISON_ERROR_CODES, DOCUMENT_COMPARISON_VERSION, DocumentComparisonError, compareDocuments } from '../services/documentComparisonService.js';
import { CHANGE_IMPACT_VERSION, analyzeChangeImpact } from '../services/changeImpactService.js';
import {
  VectorStoreError,
  deleteDocumentVectors,
} from '../services/vectorStoreService.js';
import { reindexDocuments } from '../services/reindexService.js';

export function createUploadDocumentController({
  processDocument = processUploadedDocument,
  findDocument = getDocument,
} = {}) {
  return async function upload(request, response, next) {
    if (!request.file) {
      return response.status(400).json({
        success: false,
        code: 'MISSING_FILE',
        message: 'A PDF, DOCX, XLSX, XLS, or XLSM file is required in the form field named file',
      });
    }

    try {
      const identity = identifyUploadedDocument(request.file);
      const cachedDocument = findDocument(identity.documentId);
      if (cachedDocument?.format === identity.format) {
        const document = saveDocument(cachedDocument);
        return response.status(200).json({
          success: true,
          cached: true,
          document: toPublicDocument(document),
        });
      }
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
          [DOCUMENT_ERROR_CODES.SPREADSHEET_LIMIT_EXCEEDED]: 413,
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

export function createDocumentInsightsController({ findDocument = getDocument,
  findCachedInsights = getDocumentInsights, cacheInsights = saveDocumentInsights,
  generateInsights = generateDocumentInsights } = {}) {
  return async function insights(request, response, next) {
    const documentId = request.params.documentId;
    if (typeof documentId !== 'string' || !documentId.trim() || documentId.length > 128) {
      return response.status(400).json({ success: false, code: 'INVALID_DOCUMENT_ID', message: 'A valid document ID is required' });
    }
    const document = findDocument(documentId);
    if (!document) return response.status(404).json({ success: false, code: 'DOCUMENT_NOT_FOUND', message: 'The document was not found or has expired' });
    const cached = findCachedInsights(documentId, document.documentId);
    if (cached) return response.status(200).json({ success: true, cached: true, insights: cached });
    try {
      const generated = await generateInsights(document, { signal: request.signal });
      cacheInsights(documentId, document.documentId, generated);
      return response.status(200).json({ success: true, cached: false, insights: generated });
    } catch (error) {
      if (error instanceof DocumentInsightError) {
        return response.status(422).json({ success: false, code: error.code, message: error.message });
      }
      if (error instanceof AiServiceError) {
        const status = error.code === AI_ERROR_CODES.RATE_LIMITED ? 429 : 502;
        return response.status(status).json({ success: false, code: error.code, message: 'Document insights could not be generated. Please retry.' });
      }
      return next(error);
    }
  };
}

export const documentInsights = createDocumentInsightsController();

export function createStructuredExtractionController({ findDocument = getDocument,
  findCachedExtraction = getStructuredExtraction, cacheExtraction = saveStructuredExtraction,
  extractDocument = extractStructuredDocument } = {}) {
  return async function structuredExtraction(request, response, next) {
    const documentId = request.params.documentId;
    if (typeof documentId !== 'string' || !documentId.trim() || documentId.length > 128) {
      return response.status(400).json({ success: false, code: 'INVALID_DOCUMENT_ID', message: 'A valid document ID is required' });
    }
    const document = findDocument(documentId);
    if (!document) return response.status(404).json({ success: false, code: 'DOCUMENT_NOT_FOUND', message: 'The document was not found or has expired' });
    const cached = findCachedExtraction(documentId, document.documentId);
    if (cached) return response.status(200).json({ success: true, cached: true, documentId, extraction: cached, metadata: cached.metadata });
    try {
      const extraction = await extractDocument(document);
      cacheExtraction(documentId, document.documentId, extraction);
      return response.status(200).json({ success: true, cached: false, documentId, extraction, metadata: extraction.metadata });
    } catch (error) {
      if (error instanceof StructuredExtractionError) {
        return response.status(422).json({ success: false, code: error.code, message: error.message });
      }
      if (error instanceof AiServiceError) {
        const status = error.code === AI_ERROR_CODES.RATE_LIMITED ? 429 : error.code === AI_ERROR_CODES.TIMEOUT ? 504 : 502;
        return response.status(status).json({ success: false, code: error.code, message: 'Structured extraction could not be completed. Please retry.' });
      }
      return next(error);
    }
  };
}

export const structuredExtraction = createStructuredExtractionController();

export function createDocumentComparisonController({ findDocument = getDocument,
  findCachedComparison = getDocumentComparison, cacheComparison = saveDocumentComparison,
  compare = compareDocuments } = {}) {
  return async function documentComparison(request, response, next) {
    const { documentAId, documentBId } = request.body || {};
    const validId = (id) => typeof id === 'string' && id.trim() && id.length <= 128;
    if (!validId(documentAId) || !validId(documentBId)) return response.status(400).json({ success: false, code: 'INVALID_DOCUMENT_IDS', message: 'Two valid document IDs are required' });
    if (documentAId === documentBId) return response.status(400).json({ success: false, code: COMPARISON_ERROR_CODES.SAME_DOCUMENT, message: 'Choose two different documents' });
    const documentA = findDocument(documentAId); const documentB = findDocument(documentBId);
    if (!documentA || !documentB) return response.status(404).json({ success: false, code: 'DOCUMENT_NOT_FOUND', message: 'One or both documents were not found or have expired' });
    const cached = findCachedComparison(documentA.documentId, documentB.documentId, DOCUMENT_COMPARISON_VERSION);
    if (cached) return response.status(200).json({ success: true, cached: true, comparison: cached, metadata: cached.metadata });
    try {
      const comparison = await compare(documentA, documentB);
      cacheComparison(documentA.documentId, documentB.documentId, DOCUMENT_COMPARISON_VERSION, comparison);
      return response.status(200).json({ success: true, cached: false, comparison, metadata: comparison.metadata });
    } catch (error) {
      if (error instanceof DocumentComparisonError) return response.status(422).json({ success: false, code: error.code, message: error.message });
      if (error instanceof AiServiceError) {
        const status = error.code === AI_ERROR_CODES.RATE_LIMITED ? 429 : error.code === AI_ERROR_CODES.TIMEOUT ? 504 : 502;
        return response.status(status).json({ success: false, code: error.code, message: 'Document comparison could not be completed. Please retry.' });
      }
      return next(error);
    }
  };
}

export const documentComparison = createDocumentComparisonController();
export function createChangeImpactController({findDocument=getDocument,findComparison=getDocumentComparison,cacheComparison=saveDocumentComparison,compare=compareDocuments,findImpact=getImpactAnalysis,cacheImpact=saveImpactAnalysis,analyze=analyzeChangeImpact}={}){return async function impact(request,response,next){const{documentAId,documentBId}=request.body||{};const valid=id=>typeof id==='string'&&id.trim()&&id.length<=128;if(!valid(documentAId)||!valid(documentBId))return response.status(400).json({success:false,code:'INVALID_DOCUMENT_IDS',message:'Two valid document IDs are required'});if(documentAId===documentBId)return response.status(400).json({success:false,code:COMPARISON_ERROR_CODES.SAME_DOCUMENT,message:'Choose two different documents'});const a=findDocument(documentAId),b=findDocument(documentBId);if(!a||!b)return response.status(404).json({success:false,code:'DOCUMENT_NOT_FOUND',message:'One or both documents were not found or have expired'});const cached=findImpact(a.documentId,b.documentId,DOCUMENT_COMPARISON_VERSION,CHANGE_IMPACT_VERSION);if(cached)return response.json({success:true,cached:true,impactAnalysis:cached,metadata:cached.metadata});try{let comparison=findComparison(a.documentId,b.documentId,DOCUMENT_COMPARISON_VERSION);if(!comparison){comparison=await compare(a,b);cacheComparison(a.documentId,b.documentId,DOCUMENT_COMPARISON_VERSION,comparison);}const result=await analyze(comparison,a,b);cacheImpact(a.documentId,b.documentId,DOCUMENT_COMPARISON_VERSION,CHANGE_IMPACT_VERSION,result);return response.json({success:true,cached:false,impactAnalysis:result,metadata:result.metadata});}catch(error){if(error instanceof AiServiceError)return response.status(error.code===AI_ERROR_CODES.TIMEOUT?504:502).json({success:false,code:error.code,message:'Change impact analysis could not be completed. Please retry.'});return next(error);}};}
export const changeImpact=createChangeImpactController();
