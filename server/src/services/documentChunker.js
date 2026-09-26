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

export function chunkDocument({
  documentId,
  sections,
  chunkSize,
  overlap,
  sourceType = null,
}) {
  assertChunkConfiguration(chunkSize, overlap);

  const chunks = [];

  for (const section of coalesceSections(sections, chunkSize)) {
    const text = contextualizeBlock(section).trim();

    if (!text) {
      continue;
    }

    let start = 0;

    while (start < text.length) {
      const end = findChunkEnd(text, start, chunkSize);
      const chunkText = text.slice(start, end).trim();

      if (chunkText) {
        const chunkIndex = chunks.length;
        chunks.push({
          chunkId: `${documentId}:chunk:${chunkIndex}`,
          documentId,
          chunkIndex,
          text: chunkText,
          characterCount: chunkText.length,
          approximateTokens: estimateTokenCount(chunkText),
          heading: section.heading || null,
          section: section.section || null,
          subsection: section.subsection || null,
          sourceType,
          blockType: section.type || 'paragraph',
          source: {
            page: Number.isInteger(section.page) ? section.page : null,
          },
        });
      }

      if (end >= text.length) {
        break;
      }

      start = Math.max(end - overlap, start + 1);
    }
  }

  return chunks;
}
import { contextualizeBlock } from './documentStructureService.js';
