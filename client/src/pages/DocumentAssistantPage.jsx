import { useEffect, useState } from 'react';
import { AppHeader } from '../components/AppHeader.jsx';
import { ChatPanel } from '../components/ChatPanel.jsx';
import { DocumentSidebar } from '../components/DocumentSidebar.jsx';
import { DocumentUpload } from '../components/DocumentUpload.jsx';
import { DocumentInsightsPanel } from '../components/DocumentInsightsPanel.jsx';
import { StructuredDataPanel } from '../components/StructuredDataPanel.jsx';
import { DocumentComparisonPanel } from '../components/DocumentComparisonPanel.jsx';
import { useDocumentAssistant } from '../hooks/useDocumentAssistant.js';

export function DocumentAssistantPage() {
  const assistant = useDocumentAssistant();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [view, setView] = useState('chat');
  useEffect(() => {
    function closeOnEscape(event) {
      if (event.key === 'Escape') setSidebarOpen(false);
    }
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, []);

  const sidebar = (
    <DocumentSidebar
      documents={assistant.documents}
      activeDocumentId={assistant.activeDocumentId}
      error={assistant.uploadError}
      onDismissError={assistant.dismissUploadError}
      onSelect={assistant.selectDocument}
      onRemove={assistant.removeDocument}
      onUpload={assistant.processFiles}
    />
  );

  return (
    <div className="app-shell">
      <AppHeader
        apiStatus={assistant.apiStatus}
        sidebarOpen={sidebarOpen}
        showSidebarToggle={assistant.documents.length > 0}
        hasDocuments={assistant.documents.length > 0}
        onToggleSidebar={() => setSidebarOpen((open) => !open)}
      />

      {assistant.documents.length === 0 ? (
        <main className="main-content main-content--landing">
          <DocumentUpload
            error={assistant.uploadError}
            onDismissError={assistant.dismissUploadError}
            onSelect={assistant.processFiles}
          />
        </main>
      ) : (
        <main className="workspace-shell" id="workspace">
          <div className="desktop-sidebar" id="documents">{sidebar}</div>
          {sidebarOpen ? (
            <div className="mobile-sidebar-layer">
              <button className="sidebar-backdrop" type="button" aria-label="Close document sidebar" onClick={() => setSidebarOpen(false)} />
              <div className="mobile-sidebar">{sidebar}</div>
            </div>
          ) : null}
          <div className="workspace-main"><nav className="workspace-view-tabs" aria-label="Workspace view"><button className={view === 'chat' ? 'active' : ''} onClick={() => setView('chat')}>Ask</button><button className={view === 'insights' ? 'active' : ''} onClick={() => setView('insights')}>Insights</button><button className={view === 'structured' ? 'active' : ''} onClick={() => setView('structured')}>Structured data</button><button className={view === 'compare' ? 'active' : ''} onClick={() => setView('compare')}>Compare</button></nav>
          {view === 'chat' ? <ChatPanel
            messages={assistant.messages}
            canChat={assistant.canChat}
            readyDocumentCount={assistant.readyDocumentCount}
            isAnswering={assistant.isAnswering}
            error={assistant.chatError}
            onSend={assistant.sendQuestion}
            onStop={assistant.stopAnswering}
          /> : view === 'insights' ? <DocumentInsightsPanel
            documents={assistant.documents}
            document={assistant.activeDocument}
            onSelect={assistant.selectDocument}
            onGenerate={assistant.requestInsights}
            onShowChat={() => setView('chat')}
          /> : view === 'structured' ? <StructuredDataPanel
            document={assistant.activeDocument}
            onExtract={assistant.requestExtraction}
            onShowChat={() => setView('chat')}
          /> : <DocumentComparisonPanel
            documents={assistant.documents}
            comparison={assistant.comparison}
            impact={assistant.impact}
            onCompare={assistant.requestComparison}
            onImpact={assistant.requestImpact}
          />}</div>
        </main>
      )}

      {assistant.documents.length === 0 ? (
        <footer className="app-footer">
          <span>DocuGuard AI</span>
          <span>Answers use only your uploaded document content</span>
        </footer>
      ) : null}
    </div>
  );
}
