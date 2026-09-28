import { Router } from 'express';
import {
  removeDocument,
  reindexStoredDocuments,
  uploadDocument,
  documentInsights,
} from '../controllers/documentController.js';
import { uploadSingleDocument } from '../utils/documentUpload.js';

const router = Router();

router.post('/upload', uploadSingleDocument, uploadDocument);
router.post('/reindex', reindexStoredDocuments);
router.post('/:documentId/insights', documentInsights);
router.delete('/:documentId', removeDocument);

export default router;

export function createDocumentRouter({
  uploadHandler = uploadDocument,
  deleteHandler = removeDocument,
  reindexHandler = reindexStoredDocuments,
  insightsHandler = documentInsights,
} = {}) {
  const configuredRouter = Router();
  configuredRouter.post('/upload', uploadSingleDocument, uploadHandler);
  configuredRouter.post('/reindex', reindexHandler);
  configuredRouter.post('/:documentId/insights', insightsHandler);
  configuredRouter.delete('/:documentId', deleteHandler);
  return configuredRouter;
}
