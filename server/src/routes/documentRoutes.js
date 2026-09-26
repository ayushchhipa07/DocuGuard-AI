import { Router } from 'express';
import {
  removeDocument,
  reindexStoredDocuments,
  uploadDocument,
} from '../controllers/documentController.js';
import { uploadSingleDocument } from '../utils/documentUpload.js';

const router = Router();

router.post('/upload', uploadSingleDocument, uploadDocument);
router.post('/reindex', reindexStoredDocuments);
router.delete('/:documentId', removeDocument);

export default router;

export function createDocumentRouter({
  uploadHandler = uploadDocument,
  deleteHandler = removeDocument,
  reindexHandler = reindexStoredDocuments,
} = {}) {
  const configuredRouter = Router();
  configuredRouter.post('/upload', uploadSingleDocument, uploadHandler);
  configuredRouter.post('/reindex', reindexHandler);
  configuredRouter.delete('/:documentId', deleteHandler);
  return configuredRouter;
}
