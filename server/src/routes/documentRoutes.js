import { Router } from 'express';
import {
  removeDocument,
  reindexStoredDocuments,
  uploadDocument,
  documentInsights,
  structuredExtraction,
  documentComparison,
  changeImpact,
} from '../controllers/documentController.js';
import { uploadSingleDocument } from '../utils/documentUpload.js';

const router = Router();

router.post('/upload', uploadSingleDocument, uploadDocument);
router.post('/reindex', reindexStoredDocuments);
router.post('/compare/impact', changeImpact);
router.post('/compare', documentComparison);
router.post('/:documentId/insights', documentInsights);
router.post('/:documentId/extract', structuredExtraction);
router.delete('/:documentId', removeDocument);

export default router;

export function createDocumentRouter({
  uploadHandler = uploadDocument,
  deleteHandler = removeDocument,
  reindexHandler = reindexStoredDocuments,
  insightsHandler = documentInsights,
  extractionHandler = structuredExtraction,
  comparisonHandler = documentComparison,
  impactHandler = changeImpact,
} = {}) {
  const configuredRouter = Router();
  configuredRouter.post('/upload', uploadSingleDocument, uploadHandler);
  configuredRouter.post('/reindex', reindexHandler);
  configuredRouter.post('/compare/impact', impactHandler);
  configuredRouter.post('/compare', comparisonHandler);
  configuredRouter.post('/:documentId/insights', insightsHandler);
  configuredRouter.post('/:documentId/extract', extractionHandler);
  configuredRouter.delete('/:documentId', deleteHandler);
  return configuredRouter;
}
