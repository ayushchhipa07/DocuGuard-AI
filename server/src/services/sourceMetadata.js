export function sourceFromChunk(chunk, document = {}, excerptLength = 320) {
  const source = chunk?.source || {};
  const sheetName = source.sheetName || chunk.sheetName || null;
  return {
    documentId: chunk.documentId || document.documentId,
    filename: document.filename || chunk.filename || 'Uploaded document',
    chunkId: chunk.chunkId,
    page: source.page ?? null,
    heading: chunk.heading || null,
    section: chunk.section || null,
    subsection: chunk.subsection || null,
    ...(sheetName ? {
      sheetName,
      rowStart: source.rowStart ?? chunk.rowStart ?? null,
      rowEnd: source.rowEnd ?? chunk.rowEnd ?? null,
      columnStart: source.columnStart || chunk.columnStart || null,
      columnEnd: source.columnEnd || chunk.columnEnd || null,
      range: source.range || null,
    } : {}),
    excerpt: String(chunk.text || '').replace(/\s+/gu, ' ').trim().slice(0, excerptLength),
  };
}

export function sourceIdentity(source) {
  return [
    source.documentId,
    source.chunkId,
    source.sheetName,
    source.rowStart,
    source.rowEnd,
    source.columnStart,
    source.columnEnd,
    source.page,
  ].join(':');
}
