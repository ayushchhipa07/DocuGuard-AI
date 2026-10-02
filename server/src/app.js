import express from 'express';
import aiRoutes from './routes/aiRoutes.js';
import {
  createUploadDocumentController,
  createRemoveDocumentController,
  createDocumentInsightsController,
  createStructuredExtractionController,
  createDocumentComparisonController,
  createChangeImpactController,
} from './controllers/documentController.js';
import { createDocumentRouter } from './routes/documentRoutes.js';
import { processUploadedDocument } from './services/documentService.js';
import { deleteDocumentVectors } from './services/vectorStoreService.js';
import { handleDocumentUploadError } from './utils/documentUpload.js';
import { handleUnexpectedError } from './utils/errorHandler.js';
import { createRequestContext } from './middleware/requestContext.js';
import { logger as defaultLogger } from './utils/logger.js';

export function createApp({
  processDocument = processUploadedDocument,
  deleteVectors = deleteDocumentVectors,
  generateInsights,
  extractDocument,
  compareDocuments,
  analyzeImpact,
  logger = defaultLogger,
} = {}) {
  const app = express();
  const documentRoutes = createDocumentRouter({
    uploadHandler: createUploadDocumentController({ processDocument }),
    deleteHandler: createRemoveDocumentController({ deleteVectors }),
    insightsHandler: createDocumentInsightsController(generateInsights ? { generateInsights } : {}),
    extractionHandler: createStructuredExtractionController(extractDocument ? { extractDocument } : {}),
    comparisonHandler: createDocumentComparisonController(compareDocuments ? { compare: compareDocuments } : {}),
    impactHandler: createChangeImpactController({
      ...(compareDocuments ? { compare: compareDocuments } : {}),
      ...(analyzeImpact ? { analyze: analyzeImpact } : {}),
    }),
  });

  app.disable('x-powered-by');
  app.use(createRequestContext({ logger }));
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_request, response) => {
    response.status(200).json({
      success: true,
      message: 'DocuGuard AI API is running',
    });
  });

  app.use('/api/ai', aiRoutes);
  app.use('/api/documents', documentRoutes);

  app.use('/api', (_request, response) => {
    response.status(404).json({
      success: false,
      code: 'ROUTE_NOT_FOUND',
      message: 'API route not found',
    });
  });

  app.use(handleDocumentUploadError);

  app.use(handleUnexpectedError);

  return app;
}
