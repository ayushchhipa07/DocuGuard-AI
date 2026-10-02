import { parseDocx, hasZipSignature as hasDocxZipSignature } from './docxParser.js';
import { hasXlsSignature, hasZipSignature as hasExcelZipSignature, parseExcel } from './excelParser.js';
import { hasPdfSignature, parsePdf } from './pdfParser.js';
import { DOCUMENT_FORMATS, isSpreadsheetFormat } from '../services/documentFormats.js';

export function hasDocumentSignature(format, buffer) {
  if (format === DOCUMENT_FORMATS.PDF) return hasPdfSignature(buffer);
  if (format === DOCUMENT_FORMATS.DOCX) return hasDocxZipSignature(buffer);
  if (format === DOCUMENT_FORMATS.XLS) return hasXlsSignature(buffer);
  if ([DOCUMENT_FORMATS.XLSX, DOCUMENT_FORMATS.XLSM].includes(format)) {
    return hasExcelZipSignature(buffer);
  }
  return false;
}

export async function extractDocument(format, buffer) {
  if (format === DOCUMENT_FORMATS.PDF) return parsePdf(buffer);
  if (format === DOCUMENT_FORMATS.DOCX) return parseDocx(buffer);
  if (isSpreadsheetFormat(format)) return parseExcel(buffer, { format });
  throw new TypeError(`No document extractor is registered for ${format}`);
}
