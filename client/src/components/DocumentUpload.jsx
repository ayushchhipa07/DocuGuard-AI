import { useRef, useState } from 'react';
import { DOCUMENT_ACCEPT } from './DocumentPicker.jsx';

function UploadIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5" />
      <path d="M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4.5 4.5" />
    </svg>
  );
}

const useCases = [
  {
    label: 'Students',
    title: 'Study smarter',
    text: 'Understand notes, research papers, and course material without searching every page.',
  },
  {
    label: 'Professionals',
    title: 'Find details faster',
    text: 'Locate policies, clauses, dates, and key facts across business documents in seconds.',
  },
  {
    label: 'Everyday reading',
    title: 'Make long files simple',
    text: 'Summarize reports and ask follow-up questions in clear, straightforward language.',
  },
];

export function DocumentUpload({ error, onDismissError, onSelect }) {
  const inputRef = useRef(null);
  const [isDragging, setIsDragging] = useState(false);

  function chooseFiles() {
    inputRef.current?.click();
  }

  return (
    <section className="landing-page" aria-labelledby="upload-title">
      <div className="landing-hero">
        <div className="hero-copy">
          <span className="section-kicker">Your document research assistant</span>
          <h1 id="upload-title">
            Find answers inside your documents
            <span>Without reading every page.</span>
          </h1>
          <p className="hero-summary">
            Upload PDF, Word, or Excel files, ask questions in plain language, and get clear
            answers grounded only in your documents.
          </p>

          <div className="hero-benefits" aria-label="Product benefits">
            <span><i aria-hidden="true">✓</i> Ask across multiple files</span>
            <span><i aria-hidden="true">✓</i> See the source of every answer</span>
            <span><i aria-hidden="true">✓</i> No web or outside knowledge</span>
          </div>

          <div className="audience-row" aria-label="Built for">
            <span>Built for</span>
            <strong>Students</strong>
            <strong>Researchers</strong>
            <strong>Professionals</strong>
            <strong>Teams</strong>
          </div>
        </div>

        <div className="upload-surface">
          <div className="upload-surface__heading">
            <span className="upload-surface__icon"><SearchIcon /></span>
            <div>
              <h2>Start with your documents</h2>
              <p>Your first answer is only an upload away.</p>
            </div>
          </div>

          <div
            className={`drop-zone drop-zone--compact${isDragging ? ' drop-zone--active' : ''}`}
            role="button"
            tabIndex="0"
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                chooseFiles();
              }
            }}
            onDragEnter={(event) => {
              event.preventDefault();
              setIsDragging(true);
            }}
            onDragOver={(event) => event.preventDefault()}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) {
                setIsDragging(false);
              }
            }}
            onDrop={(event) => {
              event.preventDefault();
              setIsDragging(false);
              onSelect(event.dataTransfer.files);
            }}
            onClick={chooseFiles}
          >
            <input
              ref={inputRef}
              className="visually-hidden"
              type="file"
              accept={DOCUMENT_ACCEPT}
              multiple
              tabIndex={-1}
              onChange={(event) => {
                onSelect(event.target.files);
                event.target.value = '';
              }}
            />
            <span className="drop-zone__icon"><UploadIcon /></span>
            <h3>Drop files here</h3>
            <p>or select them from your computer</p>
            <button
              className="button button--primary"
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                chooseFiles();
              }}
            >
              Upload PDF, Word, or Excel files
            </button>
            <small>Multiple files supported · 5 MB maximum per file</small>
          </div>

          {error ? (
            <div className="alert alert--error" role="alert" aria-atomic="true">
              <span aria-hidden="true">!</span>
              <p>{error}</p>
              <button
                className="alert-dismiss"
                type="button"
                onClick={onDismissError}
                aria-label="Dismiss upload error"
                title="Dismiss"
              >×</button>
            </div>
          ) : null}

          <div className="upload-privacy" id="privacy">
            <span aria-hidden="true">◇</span>
            <p><strong>Private by design.</strong> Files are processed temporarily and expire automatically.</p>
          </div>
        </div>
      </div>

      <div className="use-case-section" id="use-cases">
        <div className="landing-section-heading">
          <span className="section-kicker">One workspace, many documents</span>
          <h2>Less searching. More understanding.</h2>
        </div>
        <div className="use-case-grid">
          {useCases.map((useCase, index) => (
            <article className="use-case-card" key={useCase.label}>
              <span className="use-case-number">0{index + 1}</span>
              <small>{useCase.label}</small>
              <h3>{useCase.title}</h3>
              <p>{useCase.text}</p>
            </article>
          ))}
        </div>
      </div>

      <div className="how-it-works" id="how-it-works">
        <strong>How it works</strong>
        <ol>
          <li><span>1</span><div><strong>Upload</strong><small>Add PDF, Word, or Excel files</small></div></li>
          <li><span>2</span><div><strong>Ask</strong><small>Use your own words</small></div></li>
          <li><span>3</span><div><strong>Verify</strong><small>Review answer sources</small></div></li>
        </ol>
      </div>
      <div className="landing-footer-space" aria-hidden="true" />
    </section>
  );
}
