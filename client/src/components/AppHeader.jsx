function BrandMark() {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true">
      <path d="M16 2.5 27 7v8.1c0 6.8-4.4 12.1-11 14.4C9.4 27.2 5 21.9 5 15.1V7l11-4.5Z" />
      <path d="m11.3 16 3 3 6.7-7" />
    </svg>
  );
}

export function AppHeader({ apiStatus, sidebarOpen, onToggleSidebar, showSidebarToggle, hasDocuments }) {
  const statusLabel = {
    checking: 'Connecting',
    online: 'Service online',
    offline: 'Service unavailable',
  }[apiStatus];

  return (
    <header className="app-header">
      <div className="app-header__inner">
        {showSidebarToggle ? (
          <button
            className="mobile-menu-button"
            type="button"
            aria-label="Toggle document sidebar"
            aria-expanded={sidebarOpen}
            onClick={onToggleSidebar}
          >
            <span /><span /><span />
          </button>
        ) : null}
        <a className="brand" href="/" aria-label="DocuGuard AI home">
          <span className="brand__mark">
            <BrandMark />
          </span>
          <span>
            <strong>DocuGuard</strong>
            <small>AI document assistant</small>
          </span>
        </a>

        <nav className="top-nav" aria-label="Primary navigation">
          {hasDocuments ? (
            <>
              <a href="#documents">Documents</a>
              <a className="top-nav__active" href="#workspace">Workspace</a>
              <button type="button" disabled title="Settings are coming soon">Settings</button>
            </>
          ) : (
            <>
              <a href="#use-cases">Use cases</a>
              <a href="#how-it-works">How it works</a>
              <a href="#privacy">Privacy</a>
            </>
          )}
        </nav>

        <div className="header-actions">
          <div className={`api-pill api-pill--${apiStatus}`}>
            <span aria-hidden="true" />
            {statusLabel}
          </div>
        </div>
      </div>
    </header>
  );
}
