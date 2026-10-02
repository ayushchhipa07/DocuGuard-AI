import * as XLSX from 'xlsx';
import { documentConfig } from '../config/env.js';

const ZIP_SIGNATURES = new Set(['504b0304', '504b0506', '504b0708']);
const CFB_SIGNATURE = 'd0cf11e0a1b11ae1';
const ZIP_EOCD_SIGNATURE = 0x06054b50;
const ZIP_CENTRAL_SIGNATURE = 0x02014b50;

export const SPREADSHEET_PARSE_ERROR_CODES = Object.freeze({
  INVALID_CONTAINER: 'INVALID_CONTAINER',
  LIMIT_EXCEEDED: 'LIMIT_EXCEEDED',
  UNSUPPORTED_ENCRYPTION: 'UNSUPPORTED_ENCRYPTION',
});

export class SpreadsheetParseError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SpreadsheetParseError';
    this.code = code;
  }
}

export function hasZipSignature(buffer) {
  return Buffer.isBuffer(buffer)
    && buffer.length >= 4
    && ZIP_SIGNATURES.has(buffer.subarray(0, 4).toString('hex'));
}

export function hasXlsSignature(buffer) {
  return Buffer.isBuffer(buffer)
    && buffer.length >= 8
    && buffer.subarray(0, 8).toString('hex') === CFB_SIGNATURE;
}

function findEndOfCentralDirectory(buffer) {
  const minimum = Math.max(0, buffer.length - 65_557);
  for (let offset = buffer.length - 22; offset >= minimum; offset -= 1) {
    if (buffer.readUInt32LE(offset) === ZIP_EOCD_SIGNATURE) return offset;
  }
  return -1;
}

function inspectZipContainer(buffer, format, config) {
  const eocdOffset = findEndOfCentralDirectory(buffer);
  if (eocdOffset < 0) {
    throw new SpreadsheetParseError(
      SPREADSHEET_PARSE_ERROR_CODES.INVALID_CONTAINER,
      'The spreadsheet ZIP container is malformed',
    );
  }

  const entryCount = buffer.readUInt16LE(eocdOffset + 10);
  const centralSize = buffer.readUInt32LE(eocdOffset + 12);
  const centralOffset = buffer.readUInt32LE(eocdOffset + 16);
  if (entryCount > config.maxExcelZipEntries
    || centralOffset + centralSize > buffer.length) {
    throw new SpreadsheetParseError(
      SPREADSHEET_PARSE_ERROR_CODES.LIMIT_EXCEEDED,
      'The spreadsheet archive exceeds safe processing limits',
    );
  }

  let offset = centralOffset;
  let totalUncompressed = 0;
  const entries = new Set();

  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > buffer.length
      || buffer.readUInt32LE(offset) !== ZIP_CENTRAL_SIGNATURE) {
      throw new SpreadsheetParseError(
        SPREADSHEET_PARSE_ERROR_CODES.INVALID_CONTAINER,
        'The spreadsheet ZIP directory is malformed',
      );
    }

    const flags = buffer.readUInt16LE(offset + 8);
    const compression = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const entryEnd = offset + 46 + nameLength + extraLength + commentLength;
    if (entryEnd > buffer.length || ![0, 8].includes(compression)) {
      throw new SpreadsheetParseError(
        SPREADSHEET_PARSE_ERROR_CODES.INVALID_CONTAINER,
        'The spreadsheet archive contains an unsupported entry',
      );
    }
    if ((flags & 0x1) !== 0) {
      throw new SpreadsheetParseError(
        SPREADSHEET_PARSE_ERROR_CODES.UNSUPPORTED_ENCRYPTION,
        'Encrypted spreadsheets are not supported',
      );
    }

    totalUncompressed += uncompressedSize;
    const maxUncompressed = config.maxExcelUncompressedMb * 1024 * 1024;
    const suspiciousRatio = uncompressedSize > 1_000_000
      && uncompressedSize / Math.max(1, compressedSize) > 200;
    if (totalUncompressed > maxUncompressed || suspiciousRatio) {
      throw new SpreadsheetParseError(
        SPREADSHEET_PARSE_ERROR_CODES.LIMIT_EXCEEDED,
        'The expanded spreadsheet exceeds safe processing limits',
      );
    }

    entries.add(buffer.subarray(offset + 46, offset + 46 + nameLength)
      .toString('utf8').replaceAll('\\', '/').toLowerCase());
    offset = entryEnd;
  }

  if (!entries.has('[content_types].xml') || !entries.has('xl/workbook.xml')) {
    throw new SpreadsheetParseError(
      SPREADSHEET_PARSE_ERROR_CODES.INVALID_CONTAINER,
      'The file is not a valid Excel workbook container',
    );
  }
  if (format === 'xlsx' && entries.has('xl/vbaproject.bin')) {
    throw new SpreadsheetParseError(
      SPREADSHEET_PARSE_ERROR_CODES.INVALID_CONTAINER,
      'A macro-enabled workbook must use the XLSM extension',
    );
  }

  return { hasMacros: entries.has('xl/vbaproject.bin') };
}

function cleanText(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replaceAll('\u0000', '')
    .split('').filter((character) => {
      const code = character.charCodeAt(0);
      return code === 9 || code === 10 || code >= 32 && code !== 127;
    }).join('')
    .replace(/\r\n?/gu, '\n')
    .trim();
}

function classifyNumberFormat(format = '') {
  const normalized = String(format).replace(/"[^"]*"/gu, '');
  if (normalized.includes('%')) return 'percentage';
  if (/[$€£¥₹₩₽₫₪₱₦₲₴₵₡₭₮₸₺₼₾₿]|\b(?:USD|EUR|GBP|INR|JPY|CNY|AUD|CAD)\b/iu.test(normalized)) {
    return 'currency';
  }
  if (/^(?:0+)(?:[;_ ]|$)/u.test(normalized)) return 'identifier';
  return 'number';
}

function canonicalValue(cell) {
  const value = cell?.v;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const hasTimeComponent = /[hs]/iu.test(String(cell.z || ''));
    return hasTimeComponent ? value.toISOString() : XLSX.SSF.format('yyyy-mm-dd', value);
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value === undefined || value === null) return null;
  return cleanText(value);
}

function cellType(cell) {
  if (!cell) return 'blank';
  if (cell.v instanceof Date || cell.t === 'd') return 'date';
  if (cell.t === 'n') return classifyNumberFormat(cell.z);
  if (cell.t === 'b') return 'boolean';
  if (cell.t === 'e') return 'error';
  return 'string';
}

function toCellRecord(cell, row, column, config) {
  const formula = typeof cell?.f === 'string' ? cleanText(cell.f) : null;
  if (formula && formula.length > config.maxExcelFormulaLength) {
    throw new SpreadsheetParseError(
      SPREADSHEET_PARSE_ERROR_CODES.LIMIT_EXCEEDED,
      'A spreadsheet formula exceeds the safe length limit',
    );
  }
  const rawValue = canonicalValue(cell);
  const fallback = rawValue === null ? '' : String(rawValue);
  const displayValue = cleanText(cell?.w ?? fallback);
  const columnName = XLSX.utils.encode_col(column);
  return {
    address: `${columnName}${row + 1}`,
    row: row + 1,
    column: column + 1,
    columnName,
    value: displayValue,
    displayValue,
    rawValue,
    valueType: cellType(cell),
    numberFormat: typeof cell?.z === 'string' ? cleanText(cell.z).slice(0, 200) : null,
    formula: formula ? `=${formula.replace(/^=/u, '')}` : null,
  };
}

function isCellPopulated(cell) {
  return cell && (cell.v !== undefined && cell.v !== null || typeof cell.f === 'string');
}

function splitConsecutive(values) {
  const groups = [];
  for (const value of values) {
    const current = groups.at(-1);
    if (!current || value > current.at(-1) + 1) groups.push([value]);
    else current.push(value);
  }
  return groups;
}

function formatCellForText(cell, header = null) {
  const parts = [`${cell.address}${header ? ` (${header})` : ''}: ${cell.displayValue || '(empty)'}`];
  const raw = cell.rawValue === null ? '' : String(cell.rawValue);
  if (raw && raw !== cell.displayValue) parts.push(`raw=${raw}`);
  if (cell.formula) parts.push(`formula: ${cell.formula}`);
  return parts.join(' | ');
}

export function formatSpreadsheetRegionText(region, rows = region.rows) {
  const headers = region.headers.map((header) => `${header.columnName}=${header.value}`).join(' | ');
  const lines = [
    `Sheet: ${region.sheetName}`,
    `Region: ${region.range}`,
    `Headers: ${headers}`,
  ];

  if (region.headerCells.length) {
    lines.push(`Header row ${region.headerRow}: ${region.headerCells.map((cell) => formatCellForText(cell)).join(' ; ')}`);
  }
  for (const row of rows) {
    const byColumn = new Map(row.cells.map((cell) => [cell.column, cell]));
    const values = region.headers.map((header) => {
      const cell = byColumn.get(header.column);
      return cell ? formatCellForText(cell, header.value) : `${header.columnName}${row.row} (${header.value}): (empty)`;
    });
    lines.push(`Row ${row.row}: ${values.join(' ; ')}`);
  }
  return lines.join('\n');
}

function buildRegions(sheetName, cells, sheetIndex) {
  const rows = [...new Set(cells.map((cell) => cell.row - 1))].sort((a, b) => a - b);
  const regions = [];
  const cellsByPosition = new Map(cells.map((cell) => [`${cell.row - 1}:${cell.column - 1}`, cell]));
  const cellsByRow = new Map();
  for (const cell of cells) {
    const row = cell.row - 1;
    if (!cellsByRow.has(row)) cellsByRow.set(row, []);
    cellsByRow.get(row).push(cell);
  }

  for (const rowBand of splitConsecutive(rows)) {
    const bandCells = rowBand.flatMap((row) => cellsByRow.get(row) || []);
    const columns = [...new Set(bandCells.map((cell) => cell.column - 1))]
      .sort((a, b) => a - b);

    for (const columnBand of splitConsecutive(columns)) {
      const rowStart = rowBand[0];
      const rowEnd = rowBand.at(-1);
      const columnStart = columnBand[0];
      const columnEnd = columnBand.at(-1);
      const headerRow = rowStart;
      const headers = columnBand.map((column) => {
        const cell = cellsByPosition.get(`${headerRow}:${column}`);
        const columnName = XLSX.utils.encode_col(column);
        return {
          column: column + 1,
          columnName,
          address: `${columnName}${headerRow + 1}`,
          value: cell?.displayValue || `Column ${columnName}`,
        };
      });
      const regionRows = rowBand.slice(1).map((row) => ({
        row: row + 1,
        cells: columnBand.flatMap((column) => {
          const cell = cellsByPosition.get(`${row}:${column}`);
          return cell ? [cell] : [];
        }),
      }));
      const headerCells = columnBand.flatMap((column) => {
        const cell = cellsByPosition.get(`${headerRow}:${column}`);
        return cell ? [cell] : [];
      });
      const range = XLSX.utils.encode_range({ s: { r: rowStart, c: columnStart }, e: { r: rowEnd, c: columnEnd } });
      const region = {
        regionId: `sheet:${sheetIndex}:region:${regions.length}`,
        sheetName,
        sheetIndex,
        range,
        rowStart: rowStart + 1,
        rowEnd: rowEnd + 1,
        columnStart: XLSX.utils.encode_col(columnStart),
        columnEnd: XLSX.utils.encode_col(columnEnd),
        headerRow: headerRow + 1,
        headers,
        headerCells,
        rows: regionRows,
      };
      region.text = formatSpreadsheetRegionText(region);
      regions.push(region);
    }
  }

  return regions;
}

function parseSheet(workbook, sheetName, sheetIndex, config) {
  const worksheet = workbook.Sheets[sheetName];
  if (!worksheet?.['!ref']) {
    return { name: sheetName, index: sheetIndex, range: null, rowCount: 0,
      columnCount: 0, populatedCellCount: 0, hidden: Boolean(workbook.Workbook?.Sheets?.[sheetIndex]?.Hidden), regions: [] };
  }

  let range;
  try {
    range = XLSX.utils.decode_range(worksheet['!ref']);
  } catch {
    throw new SpreadsheetParseError(
      SPREADSHEET_PARSE_ERROR_CODES.INVALID_CONTAINER,
      `Sheet ${sheetIndex + 1} has an invalid used range`,
    );
  }
  const rowCount = range.e.r - range.s.r + 1;
  const columnCount = range.e.c - range.s.c + 1;
  const rectangularCellCount = rowCount * columnCount;
  if (rowCount > config.maxExcelRowsPerSheet
    || columnCount > config.maxExcelColumnsPerSheet
    || rectangularCellCount > config.maxExcelCells) {
    throw new SpreadsheetParseError(
      SPREADSHEET_PARSE_ERROR_CODES.LIMIT_EXCEEDED,
      `Sheet ${sheetIndex + 1} exceeds safe row, column, or cell limits`,
    );
  }

  const cells = [];
  for (let row = range.s.r; row <= range.e.r; row += 1) {
    for (let column = range.s.c; column <= range.e.c; column += 1) {
      const cell = worksheet[XLSX.utils.encode_cell({ r: row, c: column })];
      if (isCellPopulated(cell)) cells.push(toCellRecord(cell, row, column, config));
    }
  }

  return {
    name: sheetName,
    index: sheetIndex,
    range: worksheet['!ref'],
    rowCount,
    columnCount,
    populatedCellCount: cells.length,
    hidden: Boolean(workbook.Workbook?.Sheets?.[sheetIndex]?.Hidden),
    regions: buildRegions(sheetName, cells, sheetIndex),
  };
}

export async function parseExcel(buffer, { format = 'xlsx', config = documentConfig } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new SpreadsheetParseError(
      SPREADSHEET_PARSE_ERROR_CODES.INVALID_CONTAINER,
      'The spreadsheet is empty',
    );
  }

  let container = { hasMacros: false };
  if (format === 'xls') {
    if (!hasXlsSignature(buffer)) {
      throw new SpreadsheetParseError(
        SPREADSHEET_PARSE_ERROR_CODES.INVALID_CONTAINER,
        'Invalid XLS compound-file signature',
      );
    }
  } else {
    if (!hasZipSignature(buffer)) {
      throw new SpreadsheetParseError(
        SPREADSHEET_PARSE_ERROR_CODES.INVALID_CONTAINER,
        `Invalid ${format.toUpperCase()} ZIP signature`,
      );
    }
    container = inspectZipContainer(buffer, format, config);
  }

  let workbook;
  try {
    workbook = XLSX.read(buffer, {
      type: 'buffer',
      cellDates: true,
      cellFormula: true,
      cellNF: true,
      cellText: true,
      bookVBA: false,
      sheetRows: config.maxExcelRowsPerSheet + 1,
      WTF: false,
    });
  } catch (error) {
    if (error instanceof SpreadsheetParseError) throw error;
    if (/password|encrypt/iu.test(String(error?.message))) {
      throw new SpreadsheetParseError(
        SPREADSHEET_PARSE_ERROR_CODES.UNSUPPORTED_ENCRYPTION,
        'Encrypted spreadsheets are not supported',
      );
    }
    throw error;
  }

  if (!Array.isArray(workbook.SheetNames) || workbook.SheetNames.length === 0) {
    throw new SpreadsheetParseError(
      SPREADSHEET_PARSE_ERROR_CODES.INVALID_CONTAINER,
      'The workbook does not contain any worksheets',
    );
  }
  if (workbook.SheetNames.length > config.maxExcelSheets) {
    throw new SpreadsheetParseError(
      SPREADSHEET_PARSE_ERROR_CODES.LIMIT_EXCEEDED,
      'The workbook contains too many worksheets',
    );
  }

  const sheets = workbook.SheetNames.map((name, index) => parseSheet(workbook, name, index, config));
  const totalCells = sheets.reduce((sum, sheet) => sum + sheet.populatedCellCount, 0);
  if (totalCells > config.maxExcelCells) {
    throw new SpreadsheetParseError(
      SPREADSHEET_PARSE_ERROR_CODES.LIMIT_EXCEEDED,
      'The workbook contains too many populated cells',
    );
  }

  return {
    pageCount: null,
    sheetCount: sheets.length,
    hasMacros: format === 'xlsm' && container.hasMacros,
    sections: sheets.flatMap((sheet) => sheet.regions.map((region) => ({
      ...region,
      type: 'spreadsheetRegion',
      page: null,
      heading: sheet.name,
      section: sheet.name,
      subsection: region.range,
    }))),
    spreadsheet: {
      format,
      sheetCount: sheets.length,
      populatedCellCount: totalCells,
      hasMacros: format === 'xlsm' && container.hasMacros,
      sheets,
    },
  };
}
