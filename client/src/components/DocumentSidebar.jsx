import { DocumentPicker } from './DocumentPicker.jsx';
import { formatFileSize } from '../utils/documents.js';

function FileIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M7 2.75h6.6L19 8.2v13.05H7V2.75Z" />
      <path d="M13.5 2.75V8.5H19M9.75 13h6.5M9.75 16h6.5" />
    </svg>
  );
}

const statusLabels = {
  uploading: 'Uploading document…',
  processing: 'Extracting and preparing…',
  ready: 'Ready to answer questions',
  failed: 'Processing failed',
};

export function DocumentSidebar({
  documents,
  activeDocumentId,
  error,
  onDismissError,
  onSelect,
  onRemove,
  onUpload,
}) {
  return (
    <aside className="document-sidebar" aria-label="Workspace documents">
      <div className="sidebar-heading">
        <div>
          <span className="section-kicker">Your workspace</span>
          <h2>Documents</h2>
          <p>Select a file or search across all ready documents.</p>
        </div>
        <span className="document-count" aria-label={`${documents.length} documents`}>{documents.length}</span>
      </div>

      <DocumentPicker onSelect={onUpload} className="sidebar-upload-button">
        <span aria-hidden="true">＋</span> Add documents
      </DocumentPicker>

      {error ? (
        <div className="sidebar-error" role="alert" aria-atomic="true">
          <span>{error}</span>
          <button
            className="sidebar-error__dismiss"
            type="button"
            onClick={onDismissError}
            aria-label="Dismiss upload error"
            title="Dismiss"
          >×</button>
        </div>
      ) : null}

      <div className="document-list">
        {documents.map((document) => (
          <div
            className={`document-list-item${
              document.documentId === activeDocumentId ? ' document-list-item--active' : ''
            }`}
            key={document.localId}
          >
            <button
              className="document-select"
              type="button"
              onClick={() => document.documentId && onSelect(document.documentId)}
              disabled={!document.documentId}
              aria-label={`Select ${document.filename}`}
            >
              <span className={`file-icon file-icon--${document.format}`}><FileIcon /></span>
              <span className="document-list-item__body">
                <strong title={document.filename}>{document.filename}</strong>
                <span>
                  {document.format?.toUpperCase()} · {formatFileSize(document.size)}
                  {document.status === 'ready' && document.pageCount
                    ? ` · ${document.pageCount} ${document.pageCount === 1 ? 'page' : 'pages'}`
                    : document.status === 'ready' && document.sheetCount
                      ? ` · ${document.sheetCount} ${document.sheetCount === 1 ? 'sheet' : 'sheets'}`
                      : ''}
                </span>
                <span className={`status-label status-label--${document.status}`}>
                  <i aria-hidden="true" />{statusLabels[document.status]}
                </span>
              </span>
            </button>
            <button
              className="remove-document"
              type="button"
              onClick={() => onRemove(document.localId)}
              aria-label={`Remove ${document.filename}`}
              title="Remove document"
            >
              ×
            </button>
            {document.error ? <p className="document-item-error">{document.error}</p> : null}
          </div>
        ))}
      </div>

      <div className="privacy-note">
        <span aria-hidden="true">◇</span>
        <p>Files stay in temporary server memory and expire automatically.</p>
      </div>
    </aside>
  );
}
