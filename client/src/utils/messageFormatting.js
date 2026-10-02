const LABELED_FACT = /\*{0,2}([A-Z][A-Za-z0-9 /()&+_.-]{1,40}):\s*/g;
const FOLLOWING_LABELED_FACT = /^\*{0,2}([A-Z][A-Za-z0-9 /()&+_.-]{1,40}):\s*(.+)$/s;

function cleanFormattingEdge(value) {
  return String(value)
    .trim()
    .replace(/^\*{1,2}/, '')
    .replace(/\*{1,2}(?=[.!?]?$)/, '')
    .trim();
}

export function extractLabeledFacts(text) {
  const segments = String(text).split(/\s*;\s*/).filter(Boolean);
  if (segments.length < 3) return null;

  const firstSegment = segments[0];
  const labelMatches = [...firstSegment.matchAll(LABELED_FACT)];
  const firstLabel = labelMatches.at(-1);
  if (!firstLabel) return null;

  const intro = cleanFormattingEdge(firstSegment.slice(0, firstLabel.index));
  const firstValue = cleanFormattingEdge(
    firstSegment.slice(firstLabel.index + firstLabel[0].length),
  );
  if (!firstValue) return null;

  const facts = [{ label: firstLabel[1].trim(), value: firstValue }];
  for (const segment of segments.slice(1)) {
    const match = cleanFormattingEdge(segment).match(FOLLOWING_LABELED_FACT);
    if (!match) return null;
    const value = cleanFormattingEdge(match[2]);
    if (!value) return null;
    facts.push({ label: match[1].trim(), value });
  }

  return facts.length >= 3 ? { intro, facts } : null;
}
