import { formatSpreadsheetRegionText } from '../parsers/excelParser.js';
import { contextualizeBlock } from './documentStructureService.js';

function assertChunkConfiguration(chunkSize, overlap) {
  if (!Number.isInteger(chunkSize) || chunkSize < 1) {
    throw new TypeError('chunkSize must be a positive integer');
  }

  if (!Number.isInteger(overlap) || overlap < 0 || overlap >= chunkSize) {
    throw new TypeError('overlap must be a non-negative integer below chunkSize');
  }
}
function findChunkEnd(text, start, chunkSize) {
  const maximumEnd = Math.min(start + chunkSize, text.length);

  if (maximumEnd === text.length) {
    return maximumEnd;
  }

  const minimumBreak = start + Math.floor(chunkSize * 0.6);
  const candidates = ['\n\n', '\n', '. ', ' '];

  for (const separator of candidates) {
    const index = text.lastIndexOf(separator, maximumEnd);

    if (index >= minimumBreak) {
      return index + separator.length;
    }
  }

  return maximumEnd;
}

function coalesceSections(sections, chunkSize) {
  const grouped = [];

  for (const section of sections || []) {
    const previous = grouped.at(-1);
    const sameBoundary = previous
      && previous.page === section.page
      && previous.section === section.section
      && previous.subsection === section.subsection;
    const combinedLength = previous
      ? previous.text.length + 2 + String(section.text || '').length
      : Infinity;

    if (sameBoundary && combinedLength <= chunkSize) {
      previous.text = `${previous.text}\n\n${section.text}`;
      previous.type = previous.type === section.type ? previous.type : 'mixed';
    } else {
      grouped.push({ ...section });
    }
  }

  return grouped;
}

export function estimateTokenCount(text) {
  return Math.ceil(text.length / 4);
}

function spreadsheetRowColumnChunks(section, row, chunkSize) {
  const chunks = [];
  let headers = [];
  const emit = (selectedHeaders) => {
    if (!selectedHeaders.length) return;
    const columns = new Set(selectedHeaders.map((header) => header.column));
    const scoped = {
      ...section,
      headers: selectedHeaders,
      headerCells: (section.headerCells || []).filter((cell) => columns.has(cell.column)),
      columnStart: selectedHeaders[0].columnName,
      columnEnd: selectedHeaders.at(-1).columnName,
    };
    const scopedRow = { ...row, cells: row.cells.filter((cell) => columns.has(cell.column)) };
    chunks.push({
      text: formatSpreadsheetRegionText(scoped, [scopedRow]),
      columnStart: scoped.columnStart,
      columnEnd: scoped.columnEnd,
      headers: selectedHeaders,
      range: `${scoped.columnStart}${section.headerRow}:${scoped.columnEnd}${row.row}`,
    });
  };

  for (const header of section.headers || []) {
    const candidate = [...headers, header];
    const columns = new Set(candidate.map((item) => item.column));
    const scoped = { ...section, headers: candidate,
      headerCells: (section.headerCells || []).filter((cell) => columns.has(cell.column)) };
    const scopedRow = { ...row, cells: row.cells.filter((cell) => columns.has(cell.column)) };
    if (headers.length && formatSpreadsheetRegionText(scoped, [scopedRow]).length > chunkSize) {
      emit(headers);
      headers = [header];
    } else headers = candidate;
  }
  emit(headers);
  return chunks;
}
export function chunkDocument({
  documentId,
  sections,
  chunkSize,
  overlap,
  sourceType = null,
  filename = null,
}) {
  assertChunkConfiguration(chunkSize, overlap);

  const chunks = [];

  const appendChunk = (text, section, source = {}) => {
    const chunkText = text.trim();
    if (!chunkText) return;
    const chunkIndex = chunks.length;
    chunks.push({
      chunkId: `${documentId}:chunk:${chunkIndex}`,
      documentId,
      chunkIndex,
      text: chunkText,
      characterCount: chunkText.length,
      approximateTokens: estimateTokenCount(chunkText),
      filename,
      heading: section.heading || null,
      section: section.section || null,
      subsection: section.subsection || null,
      sourceType,
      blockType: section.type || 'paragraph',
      ...(section.sheetName ? {
        sheetName: section.sheetName,
        regionId: section.regionId || null,
        rowStart: source.rowStart ?? section.rowStart,
        rowEnd: source.rowEnd ?? section.rowEnd,
        columnStart: source.columnStart ?? section.columnStart,
        columnEnd: source.columnEnd ?? section.columnEnd,
        headers: source.headers || section.headers || [],
      } : {}),
      source: {
        page: Number.isInteger(section.page) ? section.page : null,
        ...(section.sheetName ? {
          sheetName: section.sheetName,
          regionId: section.regionId || null,
          range: source.range || section.range,
          rowStart: source.rowStart ?? section.rowStart,
          rowEnd: source.rowEnd ?? section.rowEnd,
          columnStart: source.columnStart ?? section.columnStart,
          columnEnd: source.columnEnd ?? section.columnEnd,
          headers: (source.headers || section.headers || []).map((header) => header.value),
        } : {}),
      },
    });
  };

  const spreadsheetSections = (sections || []).filter((section) => section.type === 'spreadsheetRegion');
  const ordinarySections = (sections || []).filter((section) => section.type !== 'spreadsheetRegion');

  for (const section of spreadsheetSections) {
    const rows = Array.isArray(section.rows) ? section.rows : [];
    if (!rows.length) {
      appendChunk(formatSpreadsheetRegionText(section, []), section, {
        rowStart: section.headerRow || section.rowStart,
        rowEnd: section.headerRow || section.rowEnd,
      });
      continue;
    }

    let batch = [];
    for (const row of rows) {
      const candidate = [...batch, row];
      const candidateText = formatSpreadsheetRegionText(section, candidate);
      if (batch.length && candidateText.length > chunkSize) {
        const text = formatSpreadsheetRegionText(section, batch);
        appendChunk(text, section, { rowStart: batch[0].row, rowEnd: batch.at(-1).row });
        batch = [row];
      } else {
        batch = candidate;
      }

      const singleRowText = formatSpreadsheetRegionText(section, batch);
      if (batch.length === 1 && singleRowText.length > chunkSize) {
        for (const columnChunk of spreadsheetRowColumnChunks(section, row, chunkSize)) {
          appendChunk(columnChunk.text, section, {
            rowStart: row.row,
            rowEnd: row.row,
            columnStart: columnChunk.columnStart,
            columnEnd: columnChunk.columnEnd,
            range: columnChunk.range,
            headers: columnChunk.headers,
          });
        }
        batch = [];
      }
    }
    if (batch.length) {
      appendChunk(formatSpreadsheetRegionText(section, batch), section, {
        rowStart: batch[0].row,
        rowEnd: batch.at(-1).row,
      });
    }
  }

  for (const section of coalesceSections(ordinarySections, chunkSize)) {
    const text = contextualizeBlock(section).trim();

    if (!text) {
      continue;
    }

    let start = 0;

    while (start < text.length) {
      const end = findChunkEnd(text, start, chunkSize);
      const chunkText = text.slice(start, end).trim();

      if (chunkText) {
        appendChunk(chunkText, section);
      }

      if (end >= text.length) {
        break;
      }

      start = Math.max(end - overlap, start + 1);
    }
  }

  return chunks;
}
