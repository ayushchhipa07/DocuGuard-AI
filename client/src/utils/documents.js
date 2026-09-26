import { MAX_DOCUMENT_SIZE_BYTES } from '../services/documentApi.js';

const supportedDocumentTypes = new Map([
  ['.pdf', new Set(['', 'application/pdf'])],
  [
    '.docx',
    new Set([
      '',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ]),
  ],
]);

export function getFileExtension(filename) {
  const index = filename.lastIndexOf('.');
  return index === -1 ? '' : filename.slice(index).toLowerCase();
}

export function validateDocument(file) {
  if (!file) {
    return 'Choose a PDF or Word document to continue.';
  }

  const allowedMimeTypes = supportedDocumentTypes.get(getFileExtension(file.name));

  if (!allowedMimeTypes || !allowedMimeTypes.has(file.type)) {
    return "This file type isn't supported. Please upload a PDF or Word document.";
  }

  if (file.size > MAX_DOCUMENT_SIZE_BYTES) {
    return 'This document is too large. Please upload a file no larger than 5 MB.';
  }

  if (file.size === 0) {
    return "We couldn't find readable text in this document.";
  }

  return null;
}

export function formatFileSize(bytes = 0) {
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }

  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

export function toFriendlyDocumentError(error) {
  const messages = {
    UNSUPPORTED_FILE_TYPE:
      "This file type isn't supported. Please upload a PDF or Word document.",
    INVALID_DOCUMENT:
      "We couldn't read this document. Check that it is a valid PDF or Word file.",
    PARSE_FAILED:
      "We couldn't extract text from this document. Please try another file.",
    EMPTY_DOCUMENT: "We couldn't find readable text in this document.",
    FILE_TOO_LARGE:
      'This document is too large. Please upload a file no larger than 5 MB.',
  };

  return messages[error?.code] || error?.message || 'The document could not be processed.';
}
