import { SourceList } from './SourceList.jsx';

function Field({ field }) {
  if (field.status === 'conflict') return <article className="structured-field structured-field--conflict">
    <div className="structured-field__heading"><strong>{field.name}</strong><span className="conflict-badge">Conflict</span></div>
    <p className="field-type">{field.type}</p>
    {field.values.map((entry) => <div className="conflict-value" key={entry.value}><p>{entry.value}</p><SourceList sources={entry.sources || []} /></div>)}
  </article>;
  return <article className="structured-field">
    <div className="structured-field__heading"><strong>{field.name}</strong><span className="field-verified">Verified</span></div>
    <p className="field-value">{field.value}</p><p className="field-type">{field.type}</p>
    <SourceList sources={field.sources || []} />
  </article>;
}

function SpreadsheetRecords({ records = [] }) {
  if (!records.length) return null;
  return <div className="structured-records">{records.map((record) => (
    <article className="structured-field" key={`${record.region}:${record.rowNumber}`}>
      <div className="structured-field__heading"><strong>Row {record.rowNumber}</strong><span className="field-verified">Verified</span></div>
      <dl>{record.fields.map((field) => <div key={`${field.name}:${field.value}`}><dt>{field.name}</dt><dd>{field.value}</dd></div>)}</dl>
      <SourceList sources={record.fields.flatMap((field) => field.sources || [])} />
    </article>
  ))}</div>;
}

export function StructuredDataPanel({ document, onExtract, onShowChat }) {
  if (!document) return <section className="structured-panel"><div className="insights-empty"><h2>Select a document</h2><p>Choose one document to extract its structured data.</p></div></section>;
  if (document.extractionStatus === 'generating') return <section className="structured-panel"><div className="insights-empty" aria-live="polite"><span className="insight-loader" /><h2>Extracting structured data</h2><p>Discovering useful fields and validating every value against document evidence.</p><button onClick={onShowChat}>Continue to chat</button></div></section>;
  if (document.extractionStatus === 'failed') return <section className="structured-panel"><div className="insights-empty"><h2>Extraction unavailable</h2><p>{document.extractionError}</p><button onClick={() => onExtract(document.documentId)}>Try again</button></div></section>;
  const extraction = document.extraction;
  if (!extraction) return <section className="structured-panel"><div className="insights-empty"><h2>Extract structured data</h2><p>DocuGuard will dynamically discover useful fields from {document.filename}. No document-specific template is used.</p><button onClick={() => onExtract(document.documentId)}>Start extraction</button></div></section>;
  return <section className="structured-panel"><div className="structured-content">
    <header><div><span className="section-kicker">Structured data</span><h2>{document.filename}</h2></div>{extraction.cached ? <span className="cache-badge">Cached result</span> : null}</header>
    {extraction.categories.length ? extraction.categories.map((category) => <section className="structured-category" key={category.name}><h3>{category.name}</h3><div className="structured-grid">{(category.fields || []).map((field) => <Field field={field} key={`${field.name}:${field.value || 'conflict'}`} />)}</div><SpreadsheetRecords records={category.records} /></section>)
      : <div className="structured-empty-result"><h3>No supported fields found</h3><p>The document did not contain values that could be safely extracted and verified.</p></div>}
    <footer>{extraction.metadata?.chunksProcessed || 0} sections processed · {extraction.metadata?.records ? `${extraction.metadata.records} spreadsheet records · ` : ''}{extraction.metadata?.llmCalls || 0} AI calls · Verify important information against its source.</footer>
  </div></section>;
}
