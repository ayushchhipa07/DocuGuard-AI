import path from 'node:path';
import { createHash } from 'node:crypto';
import { documentConfig, embeddingConfig } from '../config/env.js';
import { extractDocument, hasDocumentSignature } from '../parsers/documentExtractor.js';
import {
  SPREADSHEET_PARSE_ERROR_CODES,
  SpreadsheetParseError,
} from '../parsers/excelParser.js';
import { chunkDocument } from './documentChunker.js';
import { detectDocumentStructure } from './documentStructureService.js';
import {
  DOCUMENT_FORMATS,
  SUPPORTED_DOCUMENT_LABEL,
  getSupportedDocumentFormat,
  isSpreadsheetFormat,
} from './documentFormats.js';
import { embedDocumentChunks } from './embeddingService.js';
import { normalizeExtractedText } from './textNormalizer.js';
import { upsertDocumentChunks } from './vectorStoreService.js';

export { DOCUMENT_FORMATS } from './documentFormats.js';

export const DOCUMENT_ERROR_CODES = Object.freeze({
  INVALID_DOCUMENT: 'INVALID_DOCUMENT',
  PARSE_FAILED: 'PARSE_FAILED',
  EMPTY_DOCUMENT: 'EMPTY_DOCUMENT',
  SCANNED_PDF: 'SCANNED_PDF',
  EXTRACTED_TEXT_TOO_LARGE: 'EXTRACTED_TEXT_TOO_LARGE',
  SPREADSHEET_LIMIT_EXCEEDED: 'SPREADSHEET_LIMIT_EXCEEDED',
  EMBEDDING_FAILED: 'EMBEDDING_FAILED',
  VECTOR_INDEX_FAILED: 'VECTOR_INDEX_FAILED',
});

export class DocumentServiceError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = 'DocumentServiceError';
    this.code = code;
  }
}

export function sanitizeFilename(originalName, fallbackExtension = '') {
  const normalizedPath = String(originalName || '').replaceAll('\\', '/');
  const baseName = path.posix.basename(normalizedPath);
  const originalExtension = path.extname(baseName);
  const extension = originalExtension.toLowerCase() || fallbackExtension;
  const stem = path
    .basename(baseName, originalExtension)
    .normalize('NFKC')
    .replace(/[\p{Cc}<>:"/\\|?*]+/gu, '-')
    .replace(/^\.+|[. ]+$/g, '')
    .slice(0, 100);

  return `${stem || 'document'}${extension}`;
}

export function identifyUploadedDocument(file) {
  if (!file?.buffer?.length) {
    throw new DocumentServiceError(
      DOCUMENT_ERROR_CODES.INVALID_DOCUMENT,
      'The uploaded document is empty or invalid',
    );
  }
  const format = getSupportedDocumentFormat(file.originalname, file.mimetype);
  if (!format) {
    throw new DocumentServiceError(
      DOCUMENT_ERROR_CODES.INVALID_DOCUMENT,
      `The uploaded file type does not match a supported ${SUPPORTED_DOCUMENT_LABEL} document`,
    );
  }
  if (!hasDocumentSignature(format, file.buffer)) {
    throw new DocumentServiceError(
      DOCUMENT_ERROR_CODES.INVALID_DOCUMENT,
      `Uploaded file is not a valid ${format.toUpperCase()} document`,
    );
  }
  return {
    format,
    documentId: createHash('sha256').update(file.buffer).digest('hex'),
  };
}

function normalizeSections(sections) {
  return (sections || [])
    .map((section) => ({
      ...section,
      text: normalizeExtractedText(section?.text),
      page: Number.isInteger(section?.page) ? section.page : null,
      heading: section?.heading || null,
      section: section?.section || null,
      subsection: section?.subsection || null,
      type: section?.type || null,
    }))
    .filter((section) => section.text.length > 0);
}

export async function processUploadedDocument(
  file,
  {
    embedChunks = embedDocumentChunks,
    indexChunks = upsertDocumentChunks,
  } = {},
) {
  const { format, documentId } = identifyUploadedDocument(file);

  let parsedDocument;

  try {
    parsedDocument = await extractDocument(format, file.buffer);
  } catch (error) {
    if (error instanceof SpreadsheetParseError
      && error.code === SPREADSHEET_PARSE_ERROR_CODES.LIMIT_EXCEEDED) {
      throw new DocumentServiceError(
        DOCUMENT_ERROR_CODES.SPREADSHEET_LIMIT_EXCEEDED,
        error.message,
        { cause: error },
      );
    }
    if (error instanceof SpreadsheetParseError
      && error.code === SPREADSHEET_PARSE_ERROR_CODES.INVALID_CONTAINER) {
      throw new DocumentServiceError(
        DOCUMENT_ERROR_CODES.INVALID_DOCUMENT,
        `Uploaded file is not a valid ${format.toUpperCase()} document`,
        { cause: error },
      );
    }
    throw new DocumentServiceError(
      DOCUMENT_ERROR_CODES.PARSE_FAILED,
      `Unable to extract text from the ${format.toUpperCase()} document`,
      { cause: error },
    );
  }

  const sections = normalizeSections(parsedDocument.sections);
  const text = sections.map((section) => section.text).join('\n\n').trim();

  if (!text) {
    if (format === DOCUMENT_FORMATS.PDF && parsedDocument.pageCount > 0) {
      throw new DocumentServiceError(
        DOCUMENT_ERROR_CODES.SCANNED_PDF,
        'This PDF looks scanned or image-only. Use OCR or save it as a searchable PDF, then upload it again.',
      );
    }

    throw new DocumentServiceError(
      DOCUMENT_ERROR_CODES.EMPTY_DOCUMENT,
      'The document does not contain readable text',
    );
  }

  if (text.length > documentConfig.maxExtractedCharacters) {
    throw new DocumentServiceError(
      DOCUMENT_ERROR_CODES.EXTRACTED_TEXT_TOO_LARGE,
      'The extracted document text is too large to process safely',
    );
  }

  // A content-derived ID makes ingestion retries and re-uploads idempotent.
  // Future authenticated workspaces can namespace this digest with workspaceId.
  const filename = sanitizeFilename(file.originalname, `.${format}`);
  const title = path.basename(filename, path.extname(filename));
  const structuredSections = isSpreadsheetFormat(format)
    ? sections.map((section) => ({ ...section, documentTitle: title }))
    : detectDocumentStructure(sections, { title });
  const chunks = chunkDocument({
    documentId,
    sections: structuredSections,
    chunkSize: documentConfig.chunkSize,
    overlap: documentConfig.chunkOverlap,
    sourceType: format,
    filename,
  });
  let embeddedChunks;

  try {
    embeddedChunks = await embedChunks(chunks);
  } catch (error) {
    throw new DocumentServiceError(
      DOCUMENT_ERROR_CODES.EMBEDDING_FAILED,
      'Unable to generate document embeddings',
      { cause: error },
    );
  }

  let indexResult;

  try {
    indexResult = await indexChunks({
      documentId,
      chunks: embeddedChunks,
      embeddings: embeddedChunks.map((chunk) => chunk.embedding),
      metadata: { filename, format },
    });
  } catch (error) {
    throw new DocumentServiceError(
      DOCUMENT_ERROR_CODES.VECTOR_INDEX_FAILED,
      'Unable to store document vectors',
      { cause: error },
    );
  }

  if (indexResult?.pointCount !== embeddedChunks.length) {
    throw new DocumentServiceError(
      DOCUMENT_ERROR_CODES.VECTOR_INDEX_FAILED,
      'Unable to store every required document vector',
    );
  }

  const storedChunks = embeddedChunks.map(({ embedding: _embedding, ...chunk }) => (
    chunk
  ));

  return {
    documentId,
    filename,
    size: file.size || file.buffer.length,
    format,
    mimeType: file.mimetype,
    characterCount: text.length,
    pageCount: parsedDocument.pageCount,
    sheetCount: parsedDocument.sheetCount ?? null,
    hasMacros: parsedDocument.hasMacros ?? false,
    ...(parsedDocument.spreadsheet ? { spreadsheet: parsedDocument.spreadsheet } : {}),
    chunkCount: storedChunks.length,
    chunks: storedChunks,
    embeddingModel: embeddingConfig.model,
    embeddingDimensions: embeddedChunks[0].embedding.length,
    embeddedChunkCount: embeddedChunks.length,
    indexedChunkCount: indexResult.pointCount,
    createdAt: new Date().toISOString(),
  };
}

export function toPublicDocument(document) {
  return {
    documentId: document.documentId,
    filename: document.filename,
    size: document.size,
    format: document.format,
    mimeType: document.mimeType,
    characterCount: document.characterCount,
    pageCount: document.pageCount,
    sheetCount: document.sheetCount ?? null,
    chunkCount: document.chunkCount,
    embeddingsReady:
      document.embeddedChunkCount === document.chunkCount
      && document.chunkCount > 0,
    vectorsReady:
      document.indexedChunkCount === document.chunkCount
      && document.chunkCount > 0,
  };
}
