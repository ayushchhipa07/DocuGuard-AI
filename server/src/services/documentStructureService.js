const HEADING_MAX_LENGTH = 120;

function classifyLine(line) {
  const text = line.trim();
  if (!text) return 'empty';
  if (/^(?:[-*•]|\d+[.)])\s+/u.test(text)) return 'list';
  if (/^(?:\d+(?:\.\d+)*|[A-Z])(?:[.)]|\s+-)\s+/u.test(text)) return 'heading';

  const words = text.split(/\s+/u);
  const endsLikeSentence = /[.!?;:]$/u.test(text);
  const upperCaseHeading = text === text.toUpperCase() && /\p{L}/u.test(text);
  const titleCaseWords = words.filter((word) => /^\p{Lu}[\p{L}\d'-]*$/u.test(word));
  const titleCaseHeading = words.length <= 10
    && titleCaseWords.length / words.length >= 0.7;

  if (
    text.length <= HEADING_MAX_LENGTH
    && !endsLikeSentence
    && (upperCaseHeading || titleCaseHeading)
  ) {
    return 'heading';
  }

  const cells = text.split(/\s{2,}|\t|\s*\|\s*/u).filter(Boolean);
  if (cells.length >= 2) return 'tableRow';
  return 'paragraph';
}

export function detectDocumentStructure(sections, { title = null } = {}) {
  const blocks = [];
  let currentHeading = null;

  for (const section of sections || []) {
    const lines = String(section?.text || '').split(/\n+/u);

    for (const line of lines) {
      const text = line.trim();
      const type = classifyLine(text);
      if (type === 'empty') continue;
      if (type === 'heading') currentHeading = text;

      blocks.push({
        text,
        type,
        page: Number.isInteger(section?.page) ? section.page : null,
        heading: type === 'heading' ? text : currentHeading,
        section: currentHeading,
        subsection: null,
        documentTitle: title,
      });
    }
  }

  return blocks;
}

export function contextualizeBlock(block) {
  const labels = [
    block.documentTitle && `Document: ${block.documentTitle}`,
    block.section && `Section: ${block.section}`,
    block.subsection && `Subsection: ${block.subsection}`,
  ].filter(Boolean);

  return labels.length ? `${labels.join('\n')}\n\n${block.text}` : block.text;
}
