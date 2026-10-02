import { MAX_DOCUMENT_SIZE_BYTES } from '../services/documentApi.js';

const supportedDocumentTypes = new Map([
  ['.pdf', new Set(['application/pdf'])],
  [
    '.docx',
    new Set([
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ]),
  ],
  ['.xlsx', new Set(['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'])],
  ['.xls', new Set(['application/vnd.ms-excel'])],
  ['.xlsm', new Set(['application/vnd.ms-excel.sheet.macroenabled.12'])],
]);

export function getFileExtension(filename) {
  const index = filename.lastIndexOf('.');
  return index === -1 ? '' : filename.slice(index).toLowerCase();
}

export function validateDocument(file) {
  if (!file) {
    return 'Choose a PDF, Word, or Excel document to continue.';
  }

  const allowedMimeTypes = supportedDocumentTypes.get(getFileExtension(file.name));

  if (!allowedMimeTypes || !allowedMimeTypes.has(String(file.type || '').toLowerCase())) {
    return "This file type isn't supported. Please upload PDF, DOCX, XLSX, XLS, or XLSM.";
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

export function formatSourceLocation(source = {}) {
  const rowLabel = source.rowStart
    ? `Rows ${source.rowStart}${source.rowEnd && source.rowEnd !== source.rowStart ? `–${source.rowEnd}` : ''}`
    : null;
  const columnLabel = source.columnStart
    ? `Columns ${source.columnStart}${source.columnEnd && source.columnEnd !== source.columnStart ? `–${source.columnEnd}` : ''}`
    : null;
  return [source.sheetName && `Sheet: ${source.sheetName}`, rowLabel, columnLabel,
    source.page && `Page ${source.page}`].filter(Boolean).join(' · ');
}

export function toFriendlyDocumentError(error) {
  const messages = {
    UNSUPPORTED_FILE_TYPE:
      "This file type isn't supported. Please upload PDF, DOCX, XLSX, XLS, or XLSM.",
    INVALID_DOCUMENT:
      "We couldn't read this document. Check that it is a valid PDF, Word, or Excel file.",
    PARSE_FAILED:
      "We couldn't extract text from this document. Please try another file.",
    EMPTY_DOCUMENT: "We couldn't find readable text in this document.",
    SCANNED_PDF:
      'This PDF looks scanned or image-only. Use OCR or save it as a searchable PDF, then upload it again.',
    FILE_TOO_LARGE:
      'This document is too large. Please upload a file no larger than 5 MB.',
    SPREADSHEET_LIMIT_EXCEEDED:
      'This spreadsheet exceeds the safe sheet, row, column, cell, formula, or expanded-size limit.',
  };

  return messages[error?.code] || error?.message || 'The document could not be processed.';
}
