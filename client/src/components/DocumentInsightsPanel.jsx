import { useEffect, useState } from 'react';

function ItemList({ title, items = [] }) {
  if (!items.length) return null;
  return <section className="insight-section"><h3>{title}</h3><div className="insight-grid">{items.map((item, index) => (
    <article className="insight-card" key={`${item.label || item.title || item.description}-${index}`}>
      <strong>{item.label || item.title || item.type}</strong>
      {item.status === 'CONFLICT' ? <><span className="conflict-badge">Conflicting values</span>{item.values.map((entry) => <div key={entry.value}><p>{entry.value}</p></div>)}</>
        : <><p>{item.value || item.description || item.reason}</p>{item.context ? <small>{item.context}</small> : null}</>}
    </article>
  ))}</div></section>;
}

export function DocumentInsightsPanel({ documents, document, onSelect, onGenerate, onShowChat }) {
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const readyDocuments = documents.filter((item) => item.status === 'ready');
  useEffect(() => {
    if (document?.insightsStatus !== 'generating') { setElapsedSeconds(0); return undefined; }
    const startedAt = Date.now();
    const timer = globalThis.setInterval(() => setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000)), 1000);
    return () => globalThis.clearInterval(timer);
  }, [document?.documentId, document?.insightsStatus]);

  const toolbar = <div className="insights-toolbar">
    <label htmlFor="insight-document">Document to analyze</label>
    <div className="insights-picker-row">
      <select id="insight-document" value={document?.documentId || ''} onChange={(event) => onSelect(event.target.value)}>
        {readyDocuments.map((item) => <option key={item.documentId} value={item.documentId}>{item.filename}</option>)}
      </select>
      <button type="button" disabled={!document || Boolean(document.insights) || document.insightsStatus === 'generating'} onClick={() => onGenerate(document.documentId)}>
        {document?.insights ? 'Insights ready' : 'Generate insights'}
      </button>
    </div>
    <p>Choose a file to generate its own summary and important details. Results are cached for this document session.</p>
  </div>;

  if (!document) return <section className="insights-panel">{toolbar}<div className="insights-empty"><h2>Select a document</h2><p>Choose a ready document to view its insights.</p></div></section>;
  if (document.insightsStatus === 'generating') return <section className="insights-panel">{toolbar}<div className="insights-empty" aria-live="polite"><span className="insight-loader" /><span className="insight-status-pill">Usually 15–30 seconds</span><h2>Analyzing {document.filename}</h2><p>Extracting a summary, key facts, values, and conditions.</p><div className="insight-progress" role="progressbar" aria-label="Document analysis progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.min(92, 12 + elapsedSeconds * 3)}><span style={{ width: `${Math.min(92, 12 + elapsedSeconds * 3)}%` }} /></div><small>{elapsedSeconds}s elapsed · You can continue to chat while this finishes.</small><button onClick={onShowChat}>Continue to chat</button></div></section>;
  if (document.insightsStatus === 'failed') return <section className="insights-panel">{toolbar}<div className="insights-empty"><h2>Insights unavailable</h2><p>{document.insightsError}</p><button onClick={() => onGenerate(document.documentId)}>Try again</button></div></section>;
  const data = document.insights;
  if (!data) return <section className="insights-panel">{toolbar}<div className="insights-empty insights-empty--ready"><span className="insights-document-icon" aria-hidden="true">▤</span><span className="section-kicker">Ready to analyze</span><h2>{document.filename}</h2><p>Generate a grounded summary, key facts, important values, and document conditions.</p><span className="insight-estimate">Estimated time: 15–30 seconds</span><button onClick={() => onGenerate(document.documentId)}>Generate insights</button></div></section>;
  return <section className="insights-panel">{toolbar}<div className="insights-content">
    <header><div><span className="section-kicker">Document intelligence</span><h2>{document.filename}</h2></div><span className="insight-ready-badge">Analysis ready</span></header>
    <section className="insight-summary"><h3>Summary</h3><p>{data.summary}</p></section>
    <ItemList title="Key facts" items={data.keyFacts} /><ItemList title="Important dates" items={data.importantDates} />
    <ItemList title="Important values" items={data.importantValues} /><ItemList title="Conditions and requirements" items={data.conditions} />
    <ItemList title="Important sections" items={data.importantSections} />
    <footer>Generated from {data.metadata?.chunksProcessed || 0} document sections · Always verify important details.</footer>
  </div></section>;
}
