import path from 'node:path';
import multer from 'multer';
import { documentConfig } from '../config/env.js';
import {
  SUPPORTED_DOCUMENT_LABEL,
  SUPPORTED_DOCUMENT_TYPES,
  normalizedMimeType,
} from '../services/documentFormats.js';

export const MAX_DOCUMENT_SIZE_BYTES =
  documentConfig.maxFileSizeMb * 1024 * 1024;

export class DocumentUploadError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DocumentUploadError';
  }
}

function acceptSupportedDocument(_request, file, callback) {
  const extension = path.extname(file.originalname).toLowerCase();
  const expectedMimeTypes = SUPPORTED_DOCUMENT_TYPES.get(extension);

  if (!expectedMimeTypes?.has(normalizedMimeType(file.mimetype))) {
    callback(
      new DocumentUploadError(
        `Only ${SUPPORTED_DOCUMENT_LABEL} files with matching file types are accepted`,
      ),
    );
    return;
  }

  callback(null, true);
}

const upload = multer({
  storage: multer.memoryStorage(),
  fileFilter: acceptSupportedDocument,
  limits: {
    fileSize: MAX_DOCUMENT_SIZE_BYTES,
    files: 1,
    fields: 5,
    parts: 6,
  },
});

export const uploadSingleDocument = upload.single('file');

export function handleDocumentUploadError(error, _request, response, next) {
  if (error instanceof DocumentUploadError) {
    return response.status(400).json({
      success: false,
      code: 'UNSUPPORTED_FILE_TYPE',
      message: error.message,
    });
  }

  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      return response.status(413).json({
        success: false,
        code: 'FILE_TOO_LARGE',
        message: `Document file must not exceed ${documentConfig.maxFileSizeMb} MB`,
      });
    }

    if (
      error.code === 'LIMIT_FILE_COUNT' ||
      error.code === 'LIMIT_UNEXPECTED_FILE'
    ) {
      return response.status(400).json({
        success: false,
        code: 'INVALID_UPLOAD',
        message:
          `Upload exactly one ${SUPPORTED_DOCUMENT_LABEL} file using the form field named file`,
      });
    }

    return response.status(400).json({
      success: false,
      code: 'INVALID_UPLOAD',
      message: 'Invalid file upload',
    });
  }

  return next(error);
}
