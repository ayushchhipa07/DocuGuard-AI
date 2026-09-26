import path from 'node:path';
import { createHash } from 'node:crypto';
import { documentConfig, embeddingConfig } from '../config/env.js';
import { hasZipSignature, parseDocx } from '../parsers/docxParser.js';
import { hasPdfSignature, parsePdf } from '../parsers/pdfParser.js';
import { chunkDocument } from './documentChunker.js';
import { detectDocumentStructure } from './documentStructureService.js';
import { embedDocumentChunks } from './embeddingService.js';
import { normalizeExtractedText } from './textNormalizer.js';
import { upsertDocumentChunks } from './vectorStoreService.js';

export const DOCUMENT_FORMATS = Object.freeze({
  PDF: 'pdf',
  DOCX: 'docx',
});

export const DOCUMENT_ERROR_CODES = Object.freeze({
  INVALID_DOCUMENT: 'INVALID_DOCUMENT',
  PARSE_FAILED: 'PARSE_FAILED',
  EMPTY_DOCUMENT: 'EMPTY_DOCUMENT',
  SCANNED_PDF: 'SCANNED_PDF',
  EXTRACTED_TEXT_TOO_LARGE: 'EXTRACTED_TEXT_TOO_LARGE',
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

function getDocumentFormat(file) {
  const extension = path.extname(file.originalname).toLowerCase();

  if (extension === '.pdf' && file.mimetype === 'application/pdf') {
    return DOCUMENT_FORMATS.PDF;
  }

  if (
    extension === '.docx' &&
    file.mimetype ===
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    return DOCUMENT_FORMATS.DOCX;
  }

  throw new DocumentServiceError(
    DOCUMENT_ERROR_CODES.INVALID_DOCUMENT,
    'The uploaded file type does not match a supported PDF or DOCX document',
  );
}

function normalizeSections(sections) {
  return (sections || [])
    .map((section) => ({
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
  if (!file?.buffer?.length) {
    throw new DocumentServiceError(
      DOCUMENT_ERROR_CODES.INVALID_DOCUMENT,
      'The uploaded document is empty or invalid',
    );
  }

  const format = getDocumentFormat(file);
  const parser = format === DOCUMENT_FORMATS.PDF ? parsePdf : parseDocx;
  const hasValidSignature =
    format === DOCUMENT_FORMATS.PDF
      ? hasPdfSignature(file.buffer)
      : hasZipSignature(file.buffer);

  if (!hasValidSignature) {
    throw new DocumentServiceError(
      DOCUMENT_ERROR_CODES.INVALID_DOCUMENT,
      `Uploaded file is not a valid ${format.toUpperCase()} document`,
    );
  }

  let parsedDocument;

  try {
    parsedDocument = await parser(file.buffer);
  } catch (error) {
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
        'This PDF appears to contain scanned or image-based content and could not be read as text',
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
  const documentId = createHash('sha256').update(file.buffer).digest('hex');
  const filename = sanitizeFilename(file.originalname, `.${format}`);
  const structuredSections = detectDocumentStructure(sections, {
    title: path.basename(filename, path.extname(filename)),
  });
  const chunks = chunkDocument({
    documentId,
    sections: structuredSections,
    chunkSize: documentConfig.chunkSize,
    overlap: documentConfig.chunkOverlap,
    sourceType: format,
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
      metadata: { filename },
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
    size: file.size,
    format,
    mimeType: file.mimetype,
    characterCount: text.length,
    pageCount: parsedDocument.pageCount,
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
    chunkCount: document.chunkCount,
    embeddingsReady:
      document.embeddedChunkCount === document.chunkCount
      && document.chunkCount > 0,
    vectorsReady:
      document.indexedChunkCount === document.chunkCount
      && document.chunkCount > 0,
  };
}
