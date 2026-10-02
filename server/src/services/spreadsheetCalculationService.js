import { normalizeQuestion, tokenizeForRetrieval } from './questionNormalizer.js';
import { sourceFromChunk, sourceIdentity } from './sourceMetadata.js';

const MONTHS = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];

function normalize(value) {
  return normalizeQuestion(String(value || ''));
}

function workbookRegions(documents, question) {
  const normalizedQuestion = normalize(question);
  const regions = [];
  for (const document of documents) {
    for (const sheet of document.spreadsheet?.sheets || []) {
      const sheetMentioned = normalizedQuestion.includes(normalize(sheet.name));
      regions.push(...(sheet.regions || []).map((region) => ({
        document,
        sheet,
        region,
        sheetMentioned,
      })));
    }
  }
  const scoped = regions.some((item) => item.sheetMentioned)
    ? regions.filter((item) => item.sheetMentioned)
    : regions;
  return scoped;
}

function headerScore(question, header) {
  const normalizedQuestion = normalize(question);
  const normalizedHeader = normalize(header.value);
  if (!normalizedHeader) return 0;
  if (normalizedQuestion.includes(normalizedHeader)) return 4;
  const headerTerms = tokenizeForRetrieval(normalizedHeader);
  const queryTerms = new Set(tokenizeForRetrieval(normalizedQuestion));
  return headerTerms.length
    ? headerTerms.filter((term) => queryTerms.has(term)).length / headerTerms.length
    : 0;
}

function collectColumns(regions, question) {
  return regions.flatMap(({ document, sheet, region }) => region.headers.map((header) => {
    const cells = region.rows.flatMap((row) => row.cells
      .filter((cell) => cell.column === header.column)
      .map((cell) => ({ cell, row, document, sheet, region })));
    const numeric = cells.filter(({ cell }) => Number.isFinite(cell.rawValue)
      && ['number', 'currency', 'percentage'].includes(cell.valueType));
    const dates = cells.filter(({ cell }) => cell.valueType === 'date' && cell.rawValue);
    return { document, sheet, region, header, cells, numeric, dates,
      score: headerScore(question, header) };
  }));
}

function groupColumns(columns) {
  const groups = new Map();
  for (const column of columns) {
    const key = normalize(column.header.value);
    if (!groups.has(key)) groups.set(key, { key, label: column.header.value, columns: [], score: 0, numericCount: 0 });
    const group = groups.get(key);
    group.columns.push(column);
    group.score = Math.max(group.score, column.score);
    group.numericCount += column.numeric.length;
  }
  return [...groups.values()];
}

function selectMeasure(columns, question, { allowCountText = false } = {}) {
  const groups = groupColumns(columns)
    .filter((group) => allowCountText ? group.columns.some((column) => column.cells.length) : group.numericCount > 0)
    .sort((left, right) => right.score - left.score || right.numericCount - left.numericCount);
  if (!groups.length) return null;
  if (groups[0].score > 0) return groups[0];
  const uniqueNumeric = groups.filter((group) => group.numericCount > 0);
  if (uniqueNumeric.length === 1) return uniqueNumeric[0];
  if (allowCountText && groups.length === 1) return groups[0];
  return null;
}

function requestedMonths(question) {
  const normalized = normalize(question);
  return MONTHS.filter((month) => new RegExp(`\\b${month.slice(0, 3)}(?:${month.slice(3)})?\\b`, 'u').test(normalized));
}

function cellMatchesMonth(cell, month) {
  const monthIndex = MONTHS.indexOf(month);
  if (cell.valueType === 'date' && cell.rawValue) {
    const date = new Date(cell.rawValue);
    if (!Number.isNaN(date.getTime()) && date.getUTCMonth() === monthIndex) return true;
  }
  return normalize(cell.displayValue).includes(month)
    || normalize(cell.displayValue).includes(month.slice(0, 3));
}

function rowMatchesMonth(row, month) {
  return row.cells.some((cell) => cellMatchesMonth(cell, month));
}

function itemsForGroup(group, month = null) {
  return group.columns.flatMap((column) => column.cells.filter(({ row }) => (
    !month || rowMatchesMonth(row, month)
  )));
}

function aggregateRowKind(item) {
  const labels = item.row.cells.map((cell) => normalize(cell.displayValue));
  if (labels.some((label) => label === 'grand total')) return 'grand_total';
  if (labels.some((label) => label === 'total')) return 'total';
  if (labels.some((label) => label === 'subtotal')) return 'subtotal';
  if (/^=(?:SUM|SUBTOTAL|AGGREGATE|AVERAGE|COUNT|MIN|MAX)\s*\(/iu.test(item.cell.formula || '')) return 'formula';
  return null;
}

function withoutDoubleCountedAggregates(items, operation) {
  const classified = items.map((item) => ({ item, kind: aggregateRowKind(item) }));
  const detail = classified.filter(({ kind }) => !kind).map(({ item }) => item);
  if (operation === 'sum') {
    const authoritative = classified.filter(({ kind }) => ['grand_total', 'total'].includes(kind))
      .map(({ item }) => item);
    if (authoritative.length) return authoritative;
  }
  return detail.length ? detail : items;
}

function formatNumber(value, items) {
  const example = items.find(({ cell }) => Number.isFinite(cell.rawValue))?.cell;
  const rounded = Number(value.toFixed(10));
  if (example?.valueType === 'percentage') return `${Number((rounded * 100).toFixed(6))}%`;
  const formatted = rounded.toLocaleString('en-US', { maximumFractionDigits: 10 });
  if (example?.valueType === 'currency') {
    const symbol = example.displayValue.match(/\p{Sc}/u)?.[0] || '';
    return `${symbol}${formatted}`;
  }
  return formatted;
}

function aggregate(operation, items) {
  const values = items.map(({ cell }) => cell.rawValue).filter(Number.isFinite);
  if (!values.length) return null;
  if (operation === 'count') return values.length;
  if (operation === 'average') return values.reduce((sum, value) => sum + value, 0) / values.length;
  if (operation === 'min') return values.reduce((result, value) => Math.min(result, value), Infinity);
  if (operation === 'max') return values.reduce((result, value) => Math.max(result, value), -Infinity);
  return values.reduce((sum, value) => sum + value, 0);
}

function operationFromQuestion(question) {
  const value = normalize(question);
  if (/\b(?:average|avg|mean)\b/u.test(value)) return 'average';
  if (/\b(?:count|how many|number of)\b/u.test(value)) return 'count';
  if (/\b(?:highest|maximum|max|largest|greatest|top)\b/u.test(value)) return 'max';
  if (/\b(?:lowest|minimum|min|smallest|least)\b/u.test(value)) return 'min';
  if (/\b(?:total|sum|combined)\b/u.test(value)) return 'sum';
  return null;
}

function sourceForItem(item) {
  const chunk = item.document.chunks.find((candidate) => (
    (candidate.sheetName || candidate.source?.sheetName) === item.sheet.name
    && (candidate.source?.rowStart ?? candidate.rowStart ?? 0) <= item.row.row
    && (candidate.source?.rowEnd ?? candidate.rowEnd ?? Infinity) >= item.row.row
  ));
  if (!chunk) return null;
  return {
    ...sourceFromChunk(chunk, item.document),
    sheetName: item.sheet.name,
    rowStart: item.row.row,
    rowEnd: item.row.row,
    columnStart: item.cell.columnName,
    columnEnd: item.cell.columnName,
    range: item.cell.address,
  };
}

function sourcesForItems(items) {
  const sources = new Map();
  for (const item of items) {
    const source = sourceForItem(item);
    if (source) sources.set(sourceIdentity(source), source);
  }
  return [...sources.values()].slice(0, 30);
}

function singular(value) {
  if (value.endsWith('ies') && value.length > 4) return `${value.slice(0, -3)}y`;
  if (value.endsWith('s') && value.length > 3) return value.slice(0, -1);
  return value;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function requestedIdentifierRange(question) {
  const normalized = normalize(question);
  if (!/\b(?:list|name|names|show|which|who)\b/u.test(normalized)) return null;
  const match = normalized.match(/\b([a-z][a-z0-9_-]{1,24})\s+(\d{1,6})\s*(?:to|through|-)\s*(\d{1,6})\b/u);
  if (!match) return null;
  const start = Number(match[2]);
  const end = Number(match[3]);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start > end || end - start > 100) return null;
  return { label: singular(match[1]), start, end };
}

function identifierNumber(cell, header, row, request) {
  const labelPattern = escapeRegExp(request.label);
  const displayed = normalize(cell.displayValue);
  const direct = displayed.match(new RegExp(`^${labelPattern}\\s*0*(\\d+)$`, 'u'));
  if (direct) return Number(direct[1]);
  if (!Number.isFinite(cell.rawValue)) return null;
  const headerMatches = normalize(header?.value).includes(request.label);
  const rowLabelMatches = row.cells.some((candidate) => (
    candidate.column !== cell.column && normalize(candidate.displayValue).includes(request.label)
  ));
  return headerMatches || rowLabelMatches ? Number(cell.rawValue) : null;
}

function associatedRangeValue(question, request, region, row, identifierCell) {
  const columnHeader = region.headers.find((header) => header.column === identifierCell.column);
  const normalizedHeader = normalize(columnHeader?.value);
  if (columnHeader?.value && !normalizedHeader.includes(request.label)
    && !/^column\s+[a-z]+$/u.test(normalizedHeader)) {
    return columnHeader.value;
  }

  const candidates = row.cells.filter((cell) => cell.column !== identifierCell.column && cell.displayValue)
    .map((cell) => {
      const header = region.headers.find((item) => item.column === cell.column);
      return { cell, header, score: header ? headerScore(question, header) : 0 };
    })
    .filter(({ header }) => header && !normalize(header.value).includes(request.label))
    .sort((left, right) => right.score - left.score || left.cell.column - right.cell.column);
  if (!candidates.length) return null;
  return candidates[0].cell.displayValue;
}

function rangeListAnswer(question, documents) {
  const request = requestedIdentifierRange(question);
  if (!request) return null;
  const matches = new Map();
  for (const document of documents) {
    for (const sheet of document.spreadsheet?.sheets || []) {
      for (const region of sheet.regions || []) {
        for (const row of region.rows || []) {
          for (const cell of row.cells) {
            const header = region.headers.find((item) => item.column === cell.column);
            const number = identifierNumber(cell, header, row, request);
            if (!Number.isInteger(number) || number < request.start || number > request.end
              || matches.has(number)) continue;
            const value = associatedRangeValue(question, request, region, row, cell);
            if (!value) continue;
            matches.set(number, { number, value, item: { document, sheet, region, row, cell } });
          }
        }
      }
    }
  }
  if (!matches.size) return null;
  const ordered = [...matches.values()].sort((left, right) => left.number - right.number);
  const title = request.label[0].toUpperCase() + request.label.slice(1);
  const lines = ordered.map(({ number, value }) => `- **${title} ${number}:** ${value}`);
  const missing = [];
  for (let number = request.start; number <= request.end; number += 1) {
    if (!matches.has(number)) missing.push(number);
  }
  if (missing.length) {
    lines.push('', `Not found in the workbook: ${missing.map((number) => `${title} ${number}`).join(', ')}.`);
  }
  return {
    answer: `${title} ${request.start}–${request.end}:\n${lines.join('\n')}`,
    grounded: true,
    sources: sourcesForItems(ordered.map(({ item }) => item)),
    calculation: {
      type: 'identifier_range_list',
      identifier: request.label,
      start: request.start,
      end: request.end,
      matches: ordered.length,
      missing,
    },
  };
}

const LOOKUP_INTENT = /\b(?:amount|find|how many|number|requirement|requirements|show|value|values|what|which)\b/u;
const ANALYSIS_INTENT = /\b(?:compare|difference|change|increase|decrease|percentage|percent)\b/u;
const LOOKUP_NOISE_TERMS = new Set([
  'amount', 'data', 'detail', 'details', 'find', 'information', 'list', 'number',
  'show', 'value',
]);

const OPERATION_LABEL_TERMS = Object.freeze({
  average: ['average', 'avg', 'mean'],
  count: ['count', 'number'],
  max: ['highest', 'maximum', 'max', 'largest', 'greatest', 'top'],
  min: ['lowest', 'minimum', 'min', 'smallest', 'least'],
  sum: ['total', 'sum', 'combined'],
});

function lookupTerms(value) {
  return tokenizeForRetrieval(value).filter((term) => !LOOKUP_NOISE_TERMS.has(term));
}

function allRegionRows(region) {
  const rows = new Map();
  for (const cell of [...(region.headerCells || []), ...(region.rows || []).flatMap((row) => row.cells)]) {
    if (!rows.has(cell.row)) rows.set(cell.row, { row: cell.row, cells: [] });
    rows.get(cell.row).cells.push(cell);
  }
  for (const row of rows.values()) row.cells.sort((left, right) => left.column - right.column);
  return rows;
}

function labelMatchScore(question, queryTerms, cell) {
  if (!cell.displayValue || ['number', 'currency', 'percentage', 'date'].includes(cell.valueType)) return 0;
  const cellTerms = lookupTerms(cell.displayValue);
  if (!cellTerms.length) return 0;
  const matched = cellTerms.filter((term) => queryTerms.has(term)).length;
  const coverage = matched / cellTerms.length;
  if (matched === 0 || coverage < 0.6) return 0;
  const exactPhrase = normalize(question).includes(normalize(cell.displayValue)) ? 4 : 0;
  return exactPhrase + matched + coverage;
}

function headerMatchesQuestion(question, header) {
  const normalizedHeader = normalize(header?.value);
  if (!normalizedHeader) return false;
  if (normalize(question).includes(normalizedHeader)) return true;
  const terms = lookupTerms(header.value);
  const query = new Set(lookupTerms(question));
  return terms.length > 0 && terms.every((term) => query.has(term));
}

function lookupValueCells(question, region, row, labelCell) {
  const otherCells = row.cells.filter((cell) => cell.column !== labelCell.column && cell.displayValue);
  const requestedColumns = new Set((region.headers || [])
    .filter((header) => header.column !== labelCell.column && headerMatchesQuestion(question, header))
    .map((header) => header.column));
  const explicitlyRequested = otherCells.filter((cell) => requestedColumns.has(cell.column));
  if (explicitlyRequested.length) return explicitlyRequested;

  const cellsToRight = otherCells.filter((cell) => cell.column > labelCell.column)
    .sort((left, right) => left.column - right.column);
  const numericToRight = cellsToRight.filter((cell) => (
    Number.isFinite(cell.rawValue) || ['currency', 'percentage', 'date'].includes(cell.valueType)
  ));
  if (numericToRight.length > 1 && numericToRight.length === cellsToRight.length) {
    return numericToRight;
  }
  if (cellsToRight.length) return [cellsToRight[0]];
  const cellsToLeft = otherCells.sort((left, right) => right.column - left.column);
  return cellsToLeft.length ? [cellsToLeft[0]] : [];
}

function formatLookupAnswer(label, values, region) {
  if (values.length === 1) return `**${label}:** ${values[0].displayValue}`;
  const headers = new Map((region.headers || []).map((header) => [header.column, header.value]));
  const lines = values.map((cell) => (
    `- **${headers.get(cell.column) || cell.columnName}:** ${cell.displayValue}`
  ));
  return `${label}:\n${lines.join('\n')}`;
}

function genericLookupAnswer(question, documents) {
  const normalized = normalize(question);
  if (ANALYSIS_INTENT.test(normalized)) return null;
  const queryTerms = new Set(lookupTerms(question));
  if (!queryTerms.size) return null;
  if (!LOOKUP_INTENT.test(normalized) && queryTerms.size > 4) return null;
  const candidates = [];
  for (const document of documents) {
    for (const sheet of document.spreadsheet?.sheets || []) {
      for (const region of sheet.regions || []) {
        const rows = allRegionRows(region);
        for (const row of rows.values()) {
          for (const cell of row.cells) {
            const score = labelMatchScore(question, queryTerms, cell);
            if (score > 0) candidates.push({ score, document, sheet, region, rows, row, cell });
          }
        }
      }
    }
  }
  candidates.sort((left, right) => right.score - left.score
    || left.cell.row - right.cell.row || left.cell.column - right.cell.column);
  const operation = operationFromQuestion(question);
  for (const candidate of candidates) {
    const candidateTerms = lookupTerms(candidate.cell.displayValue);
    let values = lookupValueCells(question, candidate.region, candidate.row, candidate.cell);
    let valueRow = candidate.row;
    if (!values.length) {
      valueRow = candidate.rows.get(candidate.cell.row + 1);
      values = valueRow?.cells.filter((cell) => (
        cell.column === candidate.cell.column && cell.displayValue
      )) || [];
    }
    if (!values.length) continue;
    if (operation) {
      const operationTerms = new Set(OPERATION_LABEL_TERMS[operation] || []);
      const hasSubjectTerm = candidateTerms.some((term) => !operationTerms.has(term));
      const hasNumericValue = values.some((cell) => Number.isFinite(cell.rawValue)
        || ['currency', 'percentage'].includes(cell.valueType));
      if (!hasSubjectTerm || !hasNumericValue) continue;
    }
    const label = candidate.cell.displayValue;
    const items = values.map((cell) => ({
      document: candidate.document,
      sheet: candidate.sheet,
      region: candidate.region,
      row: valueRow,
      cell,
    }));
    return {
      answer: formatLookupAnswer(label, values, candidate.region),
      grounded: true,
      sources: sourcesForItems(items),
      calculation: {
        type: 'cell_relationship_lookup',
        sheetName: candidate.sheet.name,
        labelCell: candidate.cell.address,
        valueCells: values.map((cell) => cell.address),
      },
    };
  }
  return null;
}

function exactCellAnswer(question, documents) {
  const text = String(question);
  if (!/!\$?[A-Z]{1,3}\$?\d{1,7}\b/iu.test(text)
    && !/\bcell\s+\$?[A-Z]{1,3}\$?\d{1,7}\b/iu.test(text)) return null;
  const explicit = text.match(/!\$?([A-Z]{1,3})\$?(\d{1,7})\b/iu)
    || text.match(/\bcell\s+\$?([A-Z]{1,3})\$?(\d{1,7})\b/iu);
  if (!explicit) return null;
  const [, columnNameRaw, rowRaw] = explicit;
  const columnName = columnNameRaw.toUpperCase();
  const row = Number(rowRaw);
  for (const document of documents) {
    const sheets = document.spreadsheet?.sheets || [];
    const sheet = sheets.find((item) => normalize(question).includes(normalize(item.name)))
      || (sheets.length === 1 ? sheets[0] : null);
    if (!sheet) continue;
    for (const region of sheet.regions || []) {
      const cell = [...region.headerCells, ...region.rows.flatMap((item) => item.cells)]
        .find((item) => item.columnName === columnName && item.row === row);
      if (!cell) continue;
      const item = { cell, row: { row, cells: [cell] }, document, sheet, region };
      return {
        answer: `${sheet.name}!${cell.address} is ${cell.displayValue || '(empty)'}.`,
        grounded: true,
        sources: sourcesForItems([item]),
        calculation: { type: 'cell_lookup', sheetName: sheet.name, cell: cell.address,
          rawValue: cell.rawValue, formula: cell.formula || null },
      };
    }
  }
  return null;
}

function dateDifferenceAnswer(question, documents) {
  const normalized = normalize(question);
  if (!/\b(?:date difference|days? between|difference between)\b/u.test(normalized)) return null;
  const addresses = [...String(question).matchAll(/\b([A-Z]{1,3})(\d{1,7})\b/gu)]
    .slice(0, 2).map((match) => ({ columnName: match[1].toUpperCase(), row: Number(match[2]) }));
  if (addresses.length !== 2) return null;
  for (const document of documents) {
    const sheets = document.spreadsheet?.sheets || [];
    const sheet = sheets.find((item) => normalized.includes(normalize(item.name)))
      || (sheets.length === 1 ? sheets[0] : null);
    if (!sheet) continue;
    const allCells = sheet.regions.flatMap((region) => [
      ...region.headerCells,
      ...region.rows.flatMap((row) => row.cells),
    ]);
    const cells = addresses.map((address) => allCells.find((cell) => (
      cell.columnName === address.columnName && cell.row === address.row
    )));
    if (cells.some((cell) => cell?.valueType !== 'date' || !cell.rawValue)) continue;
    const times = cells.map((cell) => Date.parse(cell.rawValue));
    if (times.some((time) => !Number.isFinite(time))) continue;
    const days = Math.abs(times[1] - times[0]) / 86_400_000;
    const items = cells.map((cell) => ({ cell, row: { row: cell.row, cells: [cell] }, document, sheet }));
    return {
      answer: `The date difference between ${cells[0].address} (${cells[0].displayValue}) and ${cells[1].address} (${cells[1].displayValue}) is ${Number(days.toFixed(6))} days.`,
      grounded: true,
      sources: sourcesForItems(items),
      calculation: { type: 'date_difference', startCell: cells[0].address,
        endCell: cells[1].address, days },
    };
  }
  return null;
}

function comparisonAnswer(measure, months) {
  const firstItems = withoutDoubleCountedAggregates(itemsForGroup(measure, months[0])
    .filter(({ cell }) => Number.isFinite(cell.rawValue)), 'sum');
  const secondItems = withoutDoubleCountedAggregates(itemsForGroup(measure, months[1])
    .filter(({ cell }) => Number.isFinite(cell.rawValue)), 'sum');
  const first = aggregate('sum', firstItems);
  const second = aggregate('sum', secondItems);
  if (first === null || second === null) return null;
  const difference = second - first;
  const percent = first === 0 ? null : difference / Math.abs(first) * 100;
  const firstLabel = months[0][0].toUpperCase() + months[0].slice(1);
  const secondLabel = months[1][0].toUpperCase() + months[1].slice(1);
  const direction = difference > 0 ? 'increase' : difference < 0 ? 'decrease' : 'change';
  const percentageText = percent === null ? 'The percentage change is undefined because the first value is zero.'
    : `That is a ${Number(Math.abs(percent).toFixed(6))}% ${direction}.`;
  return {
    answer: `${measure.label}: ${firstLabel} ${formatNumber(first, firstItems)}; ${secondLabel} ${formatNumber(second, secondItems)}. The difference is ${formatNumber(difference, [...firstItems, ...secondItems])}. ${percentageText}`,
    grounded: true,
    sources: sourcesForItems([...firstItems, ...secondItems]),
    calculation: { type: 'comparison', operation: 'sum', column: measure.label,
      groups: [{ label: firstLabel, value: first }, { label: secondLabel, value: second }],
      difference, percentageChange: percent },
  };
}

function extremumAnswer(operation, measure, columns, month) {
  const items = withoutDoubleCountedAggregates(itemsForGroup(measure, month)
    .filter(({ cell }) => Number.isFinite(cell.rawValue)), operation);
  const value = aggregate(operation, items);
  if (value === null) return null;
  const matching = items.filter(({ cell }) => cell.rawValue === value);
  const queryMatchedDimensions = groupColumns(columns.filter((column) => column.numeric.length === 0))
    .filter((group) => group.score > 0).sort((a, b) => b.score - a.score);
  const dimension = queryMatchedDimensions[0] || groupColumns(columns.filter((column) => column.numeric.length === 0))[0];
  const labels = dimension ? matching.flatMap((item) => {
    const column = dimension.columns.find((candidate) => candidate.region === item.region);
    const cell = column?.cells.find((candidate) => candidate.row.row === item.row.row)?.cell;
    return cell?.displayValue ? [cell.displayValue] : [];
  }) : [];
  const qualified = month ? ` for ${month[0].toUpperCase() + month.slice(1)}` : '';
  const subject = labels.length ? `${[...new Set(labels)].join(', ')} has` : `The ${measure.label} ${operation === 'max' ? 'maximum' : 'minimum'} is`;
  return {
    answer: `${subject} the ${operation === 'max' ? 'highest' : 'lowest'} ${measure.label}${qualified}: ${formatNumber(value, matching)}.`,
    grounded: true,
    sources: sourcesForItems(matching),
    calculation: { type: operation, column: measure.label, value,
      rows: matching.map((item) => ({ sheetName: item.sheet.name, row: item.row.row })) },
  };
}

function dataRowsAnswer(regions, month) {
  const matching = regions.flatMap(({ document, sheet, region }) => region.rows
    .filter((row) => rowMatchesMonth(row, month))
    .map((row) => ({ document, sheet, region, row })));
  if (!matching.length) return null;
  const visible = matching.slice(0, 25);
  const lines = visible.map(({ sheet, region, row }) => {
    const headers = new Map(region.headers.map((header) => [header.column, header.value]));
    return `- ${sheet.name}, row ${row.row}: ${row.cells.map((cell) => `${headers.get(cell.column) || cell.columnName} = ${cell.displayValue}`).join('; ')}`;
  });
  const sourceItems = visible.flatMap((entry) => entry.row.cells.slice(0, 1).map((cell) => ({ ...entry, cell })));
  return {
    answer: `Data for ${month[0].toUpperCase() + month.slice(1)}:\n${lines.join('\n')}${matching.length > visible.length ? `\n${matching.length - visible.length} additional matching rows were omitted.` : ''}`,
    grounded: true,
    sources: sourcesForItems(sourceItems),
    calculation: { type: 'row_filter', filter: { month }, rowsMatched: matching.length, rowsReturned: visible.length },
  };
}

export function calculateSpreadsheetAnswer(question, documents) {
  const spreadsheetDocuments = (documents || []).filter((document) => document.spreadsheet?.sheets?.length);
  if (!spreadsheetDocuments.length) return null;
  const rangeList = rangeListAnswer(question, spreadsheetDocuments);
  if (rangeList) return rangeList;
  const dateDifference = dateDifferenceAnswer(question, spreadsheetDocuments);
  if (dateDifference) return dateDifference;
  const exact = exactCellAnswer(question, spreadsheetDocuments);
  if (exact) return exact;
  const lookup = genericLookupAnswer(question, spreadsheetDocuments);
  if (lookup) return lookup;

  const regions = workbookRegions(spreadsheetDocuments, question);
  const columns = collectColumns(regions, question);
  const months = requestedMonths(question);
  const normalized = normalize(question);
  if (months.length === 1 && /\b(?:show|list|display|data|rows?|records?)\b/u.test(normalized)) {
    return dataRowsAnswer(regions, months[0]);
  }

  const operation = operationFromQuestion(question);
  const isComparison = months.length >= 2
    && /\b(?:compare|difference|change|increase|decrease|percentage|percent)\b/u.test(normalized);
  const measure = selectMeasure(columns, question, { allowCountText: operation === 'count' });
  if (!measure) return null;
  if (isComparison) return comparisonAnswer(measure, months.slice(0, 2));
  if (!operation) return null;
  if (['max', 'min'].includes(operation)) return extremumAnswer(operation, measure, columns, months[0] || null);

  const items = itemsForGroup(measure, months[0] || null);
  const eligible = operation === 'count' ? items.filter(({ cell }) => cell.displayValue !== '')
    : items.filter(({ cell }) => Number.isFinite(cell.rawValue));
  const calculationItems = withoutDoubleCountedAggregates(eligible, operation);
  const value = operation === 'count' ? calculationItems.length : aggregate(operation, calculationItems);
  if (value === null || !calculationItems.length) return null;
  const operationLabel = { sum: 'Total', average: 'Average', count: 'Count' }[operation];
  const qualifier = months[0] ? ` for ${months[0][0].toUpperCase() + months[0].slice(1)}` : '';
  return {
    answer: `${operationLabel} ${measure.label}${qualifier}: ${operation === 'count' ? value : formatNumber(value, calculationItems)}.`,
    grounded: true,
    sources: sourcesForItems(calculationItems),
    calculation: { type: operation, column: measure.label, value,
      rows: calculationItems.map((item) => ({ sheetName: item.sheet.name, row: item.row.row })) },
  };
}
