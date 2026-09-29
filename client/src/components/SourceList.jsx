export function SourceList({ sources }) {
  const uniqueSources = [...new Map(
    sources.map((source) => [
      source.documentId || source.filename,
      source,
    ]),
  ).values()];

  if (uniqueSources.length === 0) {
    return null;
  }

  return (
    <div className="source-panel" aria-label="Answer sources">
      <strong>{uniqueSources.length === 1 ? 'Source' : 'Sources'}</strong>
      <div className="source-list">
        {uniqueSources.map((source) => (
          <div className="source-card" key={source.documentId || source.filename} title={source.filename}>
            <span className="source-card__icon" aria-hidden="true">
              <svg viewBox="0 0 24 24"><path d="M7 3h7l4 4v14H7z" /><path d="M14 3v5h5M10 12h5M10 16h5" /></svg>
            </span>
            <strong>{source.filename}</strong>
            <span className="source-card__verified" aria-label="Verified document source">✓</span>
          </div>
        ))}
      </div>
    </div>
  );
}
