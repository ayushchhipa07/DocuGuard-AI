import path from 'node:path';

export const DOCUMENT_FORMATS = Object.freeze({
  PDF: 'pdf',
  DOCX: 'docx',
  XLSX: 'xlsx',
  XLS: 'xls',
  XLSM: 'xlsm',
});

export const SPREADSHEET_FORMATS = new Set([
  DOCUMENT_FORMATS.XLSX,
  DOCUMENT_FORMATS.XLS,
  DOCUMENT_FORMATS.XLSM,
]);

export const SUPPORTED_DOCUMENT_TYPES = new Map([
  ['.pdf', new Set(['application/pdf'])],
  ['.docx', new Set([
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ])],
  ['.xlsx', new Set([
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ])],
  ['.xls', new Set(['application/vnd.ms-excel'])],
  ['.xlsm', new Set([
    'application/vnd.ms-excel.sheet.macroenabled.12',
  ])],
]);

export const SUPPORTED_DOCUMENT_LABEL = 'PDF, DOCX, XLSX, XLS, or XLSM';

export function normalizedMimeType(value) {
  return String(value || '').split(';', 1)[0].trim().toLowerCase();
}

export function getSupportedDocumentFormat(filename, mimeType) {
  const extension = path.extname(String(filename || '')).toLowerCase();
  const allowedMimeTypes = SUPPORTED_DOCUMENT_TYPES.get(extension);

  if (!allowedMimeTypes?.has(normalizedMimeType(mimeType))) return null;
  return extension.slice(1);
}

export function isSpreadsheetFormat(format) {
  return SPREADSHEET_FORMATS.has(format);
}
