export function SourceList({ sources }) {
  const uniqueSources = [...new Map(
    sources.map((source) => [
      `${source.documentId}:${source.page ?? 'document'}:${source.section ?? ''}`,
      source,
    ]),
  ).values()];

  if (uniqueSources.length === 0) {
    return null;
  }

  return (
    <div className="source-panel" aria-label="Answer sources">
      <strong>Sources</strong>
      <div className="source-list">
        {uniqueSources.map((source) => (
          <div className="source-card" key={`${source.documentId}:${source.page ?? 'document'}:${source.section ?? ''}`}>
            <span aria-hidden="true">▤</span>
            <div>
              <strong>{source.filename}</strong>
              {Number.isInteger(source.page) ? <small>Page {source.page}</small> : null}
              {source.section ? <small>{source.section}</small> : null}
              {source.excerpt ? (
                <details className="source-excerpt">
                  <summary>Why this answer?</summary>
                  <p>{source.excerpt}</p>
                </details>
              ) : null}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
