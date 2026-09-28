import { SourceList } from './SourceList.jsx';

function ItemList({ title, items = [] }) {
  if (!items.length) return null;
  return <section className="insight-section"><h3>{title}</h3><div className="insight-grid">{items.map((item, index) => (
    <article className="insight-card" key={`${item.label || item.title || item.description}-${index}`}>
      <strong>{item.label || item.title || item.type}</strong>
      {item.status === 'CONFLICT' ? <><span className="conflict-badge">Conflicting values</span>{item.values.map((entry) => <div key={entry.value}><p>{entry.value}</p><SourceList sources={entry.sources} /></div>)}</>
        : <><p>{item.value || item.description || item.reason}</p>{item.context ? <small>{item.context}</small> : null}<SourceList sources={item.sources || []} /></>}
    </article>
  ))}</div></section>;
}

export function DocumentInsightsPanel({ document, onRetry, onShowChat }) {
  if (!document) return <section className="insights-panel"><div className="insights-empty"><h2>Select a document</h2><p>Choose a ready document to view its insights.</p></div></section>;
  if (document.insightsStatus === 'generating') return <section className="insights-panel"><div className="insights-empty" aria-live="polite"><span className="insight-loader" /><h2>Analyzing document</h2><p>Extracting a summary, key facts, dates, values, and conditions. Chat remains available.</p><button onClick={onShowChat}>Continue to chat</button></div></section>;
  if (document.insightsStatus === 'failed') return <section className="insights-panel"><div className="insights-empty"><h2>Insights unavailable</h2><p>{document.insightsError}</p><button onClick={() => onRetry(document.documentId)}>Try again</button></div></section>;
  const data = document.insights;
  if (!data) return <section className="insights-panel"><div className="insights-empty"><h2>Generate document insights</h2><button onClick={() => onRetry(document.documentId)}>Generate insights</button></div></section>;
  return <section className="insights-panel"><div className="insights-content">
    <header><span className="section-kicker">Document intelligence</span><h2>{document.filename}</h2></header>
    <section className="insight-summary"><h3>Summary</h3><p>{data.summary}</p><SourceList sources={data.summarySources || []} /></section>
    <ItemList title="Key facts" items={data.keyFacts} /><ItemList title="Important dates" items={data.importantDates} />
    <ItemList title="Important values" items={data.importantValues} /><ItemList title="Conditions and requirements" items={data.conditions} />
    <ItemList title="Important sections" items={data.importantSections} />
    <footer>Generated from {data.metadata?.chunksProcessed || 0} document sections · Always verify important details.</footer>
  </div></section>;
}
