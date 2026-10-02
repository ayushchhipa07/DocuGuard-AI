import { useEffect, useRef, useState } from 'react';
import { SafeMessageContent } from './SafeMessageContent.jsx';
import { SourceList } from './SourceList.jsx';

function SendIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 4 17 8-17 8 3-8-3-8Z" /><path d="M7 12h14" /></svg>;
}

function StopIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="1" /></svg>;
}

function AssistantIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 20 6.5v5.9c0 4.8-3.2 8.3-8 9.6-4.8-1.3-8-4.8-8-9.6V6.5L12 3Z" /><path d="m8.5 12 2.2 2.2 4.8-5" /></svg>;
}

function GroundedIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 20 6.5v5.9c0 4.8-3.2 8.3-8 9.6-4.8-1.3-8-4.8-8-9.6V6.5L12 3Z" /><path d="m8.5 12 2.2 2.2 4.8-5" /></svg>;
}

function CopyIcon({ copied = false }) {
  return copied
    ? <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4L19 6" /></svg>
    : <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="11" height="11" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></svg>;
}

const suggestedQuestions = [
  { label: 'Quick overview', question: 'Summarize the documents' },
  { label: 'Important details', question: 'What are the key points in these documents?' },
  { label: 'Dates and deadlines', question: 'List the important dates and deadlines' },
];

function formatTime(timestamp) {
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(
    new Date(timestamp),
  );
}

export function ChatPanel({ messages, canChat, readyDocumentCount, isAnswering, error, onSend, onStop }) {
  const [draft, setDraft] = useState('');
  const [copiedMessageId, setCopiedMessageId] = useState(null);
  const messageListRef = useRef(null);
  const inputRef = useRef(null);
  const shouldAutoScrollRef = useRef(true);

  useEffect(() => {
    const messageList = messageListRef.current;

    if (messageList && shouldAutoScrollRef.current) {
      messageList.scrollTop = messageList.scrollHeight;
    }
  }, [messages, isAnswering]);

  function trackScrollPosition() {
    const messageList = messageListRef.current;
    if (!messageList) return;
    const distanceFromBottom = messageList.scrollHeight
      - messageList.scrollTop
      - messageList.clientHeight;
    shouldAutoScrollRef.current = distanceFromBottom < 120;
  }

  useEffect(() => {
    const textarea = inputRef.current;
    if (textarea) {
      textarea.style.height = 'auto';
      textarea.style.height = `${Math.min(textarea.scrollHeight, 144)}px`;
    }
  }, [draft]);

  async function submitQuestion(event) {
    event?.preventDefault();
    const question = draft.trim();
    if (!question || !canChat || isAnswering) return;
    setDraft('');
    await onSend(question);
  }

  async function copyAnswer(message) {
    if (!message.content || !globalThis.navigator?.clipboard) return;
    try {
      await globalThis.navigator.clipboard.writeText(message.content);
      setCopiedMessageId(message.id);
      globalThis.setTimeout(() => setCopiedMessageId((current) => current === message.id ? null : current), 1800);
    } catch {
      setCopiedMessageId(null);
    }
  }

  return (
    <section className="chat-panel" aria-labelledby="chat-title">
      <div className="chat-panel__header">
        <div><span className="section-kicker">Document workspace</span><h1 id="chat-title">Ask your documents</h1></div>
        <div className="context-status" aria-label="Workspace status">
          <span className="grounded-badge"><GroundedIcon />Document-only answers</span>
          <span className={`context-badge${canChat ? '' : ' context-badge--waiting'}`}>
            {canChat ? `${readyDocumentCount} ready` : 'Waiting for documents'}
          </span>
        </div>
      </div>

      <div
        ref={messageListRef}
        className="message-list"
        aria-live="polite"
        aria-busy={isAnswering}
        onScroll={trackScrollPosition}
      >
        {messages.length === 0 ? (
          <div className="chat-empty-state">
            <span className="chat-empty-state__icon"><AssistantIcon /></span>
            {canChat ? <span className="empty-state-label">Ready to help</span> : null}
            <h2>{canChat ? 'What would you like to know?' : 'Add a document to begin'}</h2>
            <p>{canChat
              ? 'Ask a focused question or choose a starting point below. Answers stay grounded in your uploaded files.'
              : 'Upload a PDF, Word, or Excel document. DocuGuard only answers from the content you provide.'}</p>
            {canChat ? (
              <div className="example-prompts" aria-label="Suggested questions">
                {suggestedQuestions.map((suggestion) => (
                  <button
                    type="button"
                    key={suggestion.label}
                    disabled={isAnswering}
                    onClick={() => onSend(suggestion.question)}
                  >
                    <span>{suggestion.label}</span>
                    <strong>{suggestion.question}</strong>
                    <i aria-hidden="true">→</i>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {messages.map((message) => (
          <article className={`message message--${message.role}`} key={message.id}>
            <div className="message__avatar" aria-hidden="true">{message.role === 'assistant' ? <AssistantIcon /> : 'U'}</div>
            <div className="message__content">
              <div className="message__meta">
                <strong>{message.role === 'assistant' ? 'DocuGuard AI' : 'You'}</strong>
                <time dateTime={message.timestamp}>{formatTime(message.timestamp)}</time>
              </div>
              {message.content ? <SafeMessageContent content={message.content} enhanceStructuredContent={message.role === 'assistant'} /> : (
                <div className="stream-waiting" role="status" aria-label="DocuGuard is preparing an answer">
                  <span /><span /><span />
                </div>
              )}
              {message.streamStatus === 'cancelled' ? <p className="stream-status">Generation stopped.</p> : null}
              {message.streamStatus === 'interrupted' ? <p className="stream-status stream-status--error">Response interrupted.</p> : null}
              {message.streamStatus === 'complete' && message.grounded && readyDocumentCount > 1
                ? <SourceList sources={message.sources} />
                : null}
              {message.role === 'assistant' && message.content && message.streamStatus !== 'streaming' && message.streamStatus !== 'waiting' ? (
                <div className="message-actions">
                  <button
                    className={`message-action${copiedMessageId === message.id ? ' message-action--copied' : ''}`}
                    type="button"
                    onClick={() => copyAnswer(message)}
                    aria-label={copiedMessageId === message.id ? 'Answer copied' : 'Copy answer'}
                    title={copiedMessageId === message.id ? 'Copied' : 'Copy answer'}
                  >
                    <CopyIcon copied={copiedMessageId === message.id} />
                    <span>{copiedMessageId === message.id ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
              ) : null}
            </div>
          </article>
        ))}
      </div>

      {error ? <div className="alert alert--error chat-error" role="alert"><span>!</span>{error}</div> : null}

      <form className="composer-wrap" onSubmit={submitQuestion}>
        <label className="visually-hidden" htmlFor="document-question">Ask a question about your documents</label>
        <div className="chat-composer">
          <textarea
            id="document-question"
            ref={inputRef}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                submitQuestion();
              }
            }}
            placeholder="Ask a question about your documents..."
            rows="1"
            maxLength="4000"
            disabled={!canChat || isAnswering}
          />
          {isAnswering ? (
            <button className="send-button stop-button" type="button" onClick={onStop} aria-label="Stop generating"><StopIcon /></button>
          ) : (
            <button className="send-button" type="submit" disabled={!canChat || !draft.trim()} aria-label="Send question"><SendIcon /></button>
          )}
        </div>
        <div className="composer-hint">
          <span className="composer-assurance">
            <span className="grounding-hint"><GroundedIcon />Answers use uploaded documents only</span>
            <span className="accuracy-hint">DocuGuard can make mistakes. Double-check important information.</span>
          </span>
          <span className="composer-shortcuts">{draft.length.toLocaleString()} / 4,000 · Enter to send · Shift + Enter for a new line</span>
        </div>
      </form>
    </section>
  );
}
