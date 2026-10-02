import { useMemo, useState } from 'react';
import { SourceList } from './SourceList.jsx';

const filters = ['all', 'added', 'removed', 'modified', 'conflict', 'uncertain'];
function Change({ change }) {
  return <article className={`comparison-change comparison-change--${change.type}`}>
    <header><span className="change-type">{change.type.replace('_', ' ')}</span><span>{Math.round(change.confidence * 100)}% confidence</span></header>
    <h3>{change.title}</h3>{change.subtype ? <p className="field-type">{change.subtype.replaceAll('_', ' ')}</p> : null}
    <div className="comparison-sides">
      {change.before ? <div><strong>Before</strong><p>{change.before.value}</p><SourceList sources={[change.before.source]} /></div> : null}
      {change.after ? <div><strong>After</strong><p>{change.after.value}</p><SourceList sources={[change.after.source]} /></div> : null}
      {change.alternatives?.map((entry) => <div key={`${entry.source.chunkId}:${entry.value}`}><strong>Conflicting value</strong><p>{entry.value}</p><SourceList sources={[entry.source]} /></div>)}
    </div>
  </article>;
}

export function DocumentComparisonPanel({ documents, comparison, impact, onCompare, onImpact }) {
  const ready = documents.filter((document) => document.status === 'ready');
  const [documentAId, setDocumentAId] = useState(ready[0]?.documentId || '');
  const [documentBId, setDocumentBId] = useState(ready[1]?.documentId || '');
  const [filter, setFilter] = useState('all');
  const [mode,setMode]=useState('comparison');
  const changes = useMemo(() => (comparison.result?.changes || []).filter((change) => filter === 'all' || change.type === filter), [comparison.result, filter]);
  return <section className="compare-panel"><div className="compare-content">
    <header><span className="section-kicker">Document comparison</span><h2>Compare two documents</h2><p>Find grounded additions, removals, value changes, and meaningful wording differences.</p><div className="comparison-filters"><button className={mode==='comparison'?'active':''} onClick={()=>setMode('comparison')}>Comparison</button><button className={mode==='impact'?'active':''} onClick={()=>setMode('impact')}>Impact analysis</button></div></header>
    <div className="compare-selector"><label>Document A<select value={documentAId} onChange={(event) => setDocumentAId(event.target.value)}><option value="">Select document</option>{ready.map((document) => <option key={document.documentId} value={document.documentId}>{document.filename}</option>)}</select></label>
      <span aria-hidden="true">→</span><label>Document B<select value={documentBId} onChange={(event) => setDocumentBId(event.target.value)}><option value="">Select document</option>{ready.map((document) => <option key={document.documentId} value={document.documentId}>{document.filename}</option>)}</select></label>
      <button disabled={!documentAId || !documentBId || documentAId === documentBId || comparison.status === 'loading'} onClick={() => mode==='impact'?onImpact(documentAId,documentBId):onCompare(documentAId, documentBId)}>{mode==='impact'?(impact.status==='loading'?'Analyzing…':'Analyze impact'):(comparison.status === 'loading' ? 'Comparing…' : 'Compare')}</button></div>
    {mode==='impact'&&impact.status==='failed'?<div className="compare-error">{impact.error}</div>:null}
    {mode==='impact'&&impact.status==='ready'?<><div className="comparison-summary">{Object.entries(impact.result.summary).map(([k,v])=><div key={k}><strong>{v}</strong><span>{k}</span></div>)}</div><div className="comparison-list">{impact.result.impacts.map(item=><article className={`comparison-change comparison-change--${item.type}`} key={item.impactId}><header><span className="change-type">{item.type}</span><span>{Math.round(item.confidence*100)}% confidence</span></header><h3>{item.title}</h3><p>{item.description}</p><SourceList sources={item.relatedSources}/></article>)}</div></>:null}
    {mode==='impact'?null:<>
    {ready.length < 2 ? <div className="compare-notice">Upload at least two ready PDF, DOCX, XLSX, XLS, or XLSM documents to compare them.</div> : null}
    {documentAId && documentAId === documentBId ? <div className="compare-error">Choose two different documents.</div> : null}
    {comparison.status === 'failed' ? <div className="compare-error" role="alert">{comparison.error}</div> : null}
    {comparison.status === 'loading' ? <div className="insights-empty"><span className="insight-loader" /><h2>Comparing documents</h2><p>Aligning sections and validating meaningful changes.</p></div> : null}
    {comparison.status === 'ready' && comparison.result?.relationship === 'unrelated' ? <div className="compare-notice"><strong>These documents appear unrelated.</strong><p>DocuGuard did not force uncertain sections into an artificial comparison.</p></div> : null}
    {comparison.status === 'ready' && comparison.result?.relationship === 'related' ? <>
      <div className="comparison-summary">{Object.entries(comparison.result.summary).map(([name, value]) => <div key={name}><strong>{value}</strong><span>{name.replace(/([A-Z])/g, ' $1')}</span></div>)}</div>
      <div className="comparison-filters">{filters.map((name) => <button className={filter === name ? 'active' : ''} key={name} onClick={() => setFilter(name)}>{name}</button>)}</div>
      <div className="comparison-list">{changes.length ? changes.map((change) => <Change change={change} key={change.changeId} />) : <p className="compare-notice">No changes match this filter.</p>}</div>
      <footer>{comparison.result.cached ? 'Cached comparison · ' : ''}{comparison.result.metadata?.deterministicComparisons || 0} deterministic checks · {comparison.result.metadata?.semanticComparisons || 0} semantic checks · {comparison.result.metadata?.llmCalls || 0} AI calls</footer>
    </> : null}</>}
  </div></section>;
}
