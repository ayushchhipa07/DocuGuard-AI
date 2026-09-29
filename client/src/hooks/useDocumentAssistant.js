import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { streamDocumentQuestion } from '../services/aiApi.js';
import { deleteDocument, generateDocumentInsights, uploadDocument } from '../services/documentApi.js';
import { getApiHealth } from '../services/healthApi.js';
import {
  getFileExtension,
  toFriendlyDocumentError,
  validateDocument,
} from '../utils/documents.js';
import { updateMessage } from '../utils/chatMessages.js';

const MAX_CONVERSATION_MESSAGES = 6;
const MAX_WORKSPACE_DOCUMENTS = 10;
const WORKSPACE_STORAGE_KEY = 'docuguard.workspace.documents.v1';

function loadStoredDocuments() {
  try {
    const stored = JSON.parse(localStorage.getItem(WORKSPACE_STORAGE_KEY) || '[]');
    return Array.isArray(stored) ? stored.map((document) => ({ ...document, status: 'ready', insightsStatus: 'idle' })) : [];
  } catch { return []; }
}

function createId() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
}

function createMessage(role, content, options = {}) {
  return {
    id: createId(),
    role,
    content,
    timestamp: new Date().toISOString(),
    sources: options.sources || [],
    grounded: options.grounded ?? null,
    streamStatus: options.streamStatus || null,
  };
}

function cachedSummaryFor(documents, question) {
  if (!/^\s*(summar(?:ize|ise)|give (?:me )?an? (?:summary|overview)|what are the key points)\b/i.test(question)) return null;
  if (!documents.length || documents.some((document) => document.insightsStatus !== 'ready' || !document.insights)) return null;
  const sections = documents.map((document) => {
    const insight = document.insights;
    const facts = (insight.keyFacts || []).slice(0, 6).map((fact) => `- **${fact.label}:** ${fact.value}`);
    return [`## ${document.filename}`, insight.summary, facts.length ? `### Key Points\n${facts.join('\n')}` : null].filter(Boolean).join('\n\n');
  });
  const sources = documents.flatMap((document) => document.insights.summarySources || []);
  return { answer: `# Document Summary\n\n${sections.join('\n\n')}`, sources };
}

function createPendingDocument(file) {
  return {
    localId: createId(),
    filename: file.name,
    size: file.size,
    format: getFileExtension(file.name).slice(1),
    status: 'uploading',
    error: '',
  };
}

export function useDocumentAssistant() {
  const [apiStatus, setApiStatus] = useState('checking');
  const [documents, setDocuments] = useState(loadStoredDocuments);
  const [activeDocumentId, setActiveDocumentId] = useState(() => loadStoredDocuments()[0]?.documentId || null);
  const [uploadError, setUploadError] = useState('');
  const [messages, setMessages] = useState([]);
  const [isAnswering, setIsAnswering] = useState(false);
  const [chatError, setChatError] = useState('');
  const uploadControllersRef = useRef(new Map());
  const chatControllerRef = useRef(null);
  const insightControllersRef = useRef(new Map());

  useEffect(() => {
    const controller = new AbortController();

    getApiHealth({ signal: controller.signal })
      .then(() => setApiStatus('online'))
      .catch((error) => {
        if (error.name !== 'AbortError') {
          setApiStatus('offline');
        }
      });

    return () => controller.abort();
  }, []);

  useEffect(() => () => {
    chatControllerRef.current?.abort();
    for (const controller of uploadControllersRef.current.values()) {
      controller.abort();
    }
    for (const controller of insightControllersRef.current.values()) controller.abort();
  }, []);

  const requestInsights = useCallback(async (documentId) => {
    if (!documentId || insightControllersRef.current.has(documentId)) return;
    const controller = new AbortController();
    insightControllersRef.current.set(documentId, controller);
    setDocuments((current) => current.map((document) => document.documentId === documentId
      ? { ...document, insightsStatus: 'generating', insightsError: '' } : document));
    try {
      const insights = await generateDocumentInsights(documentId, { signal: controller.signal });
      setDocuments((current) => current.map((document) => document.documentId === documentId
        ? { ...document, insights, insightsStatus: 'ready', insightsError: '' } : document));
    } catch (error) {
      if (error.name !== 'AbortError') setDocuments((current) => current.map((document) => document.documentId === documentId
        ? { ...document, insightsStatus: 'failed', insightsError: error.message || 'Insights could not be generated.' } : document));
    } finally { insightControllersRef.current.delete(documentId); }
  }, []);

  useEffect(() => {
    const safeDocuments = documents.filter((document) => document.status === 'ready').map(({ documentId, localId, filename, size, format, pageCount }) => ({ documentId, localId, filename, size, format, pageCount }));
    localStorage.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify(safeDocuments));
  }, [documents]);

  useEffect(() => {
    for (const document of documents) {
      if (document.status === 'ready' && (!document.insightsStatus || document.insightsStatus === 'idle')) requestInsights(document.documentId);
    }
  }, [documents, requestInsights]);

  const readyDocuments = useMemo(
    () => documents.filter((document) => document.status === 'ready'),
    [documents],
  );

  const processFiles = useCallback(async (fileList) => {
    const files = [...(fileList || [])];

    if (files.length === 0) {
      return;
    }

    setUploadError('');
    const remainingSlots = Math.max(0, MAX_WORKSPACE_DOCUMENTS - documents.length);
    const acceptedFiles = files.slice(0, remainingSlots);

    if (acceptedFiles.length < files.length) {
      setUploadError(`A workspace can contain up to ${MAX_WORKSPACE_DOCUMENTS} documents.`);
    }

    for (const file of acceptedFiles) {
      const validationError = validateDocument(file);

      if (validationError) {
        const failedDocument = {
          ...createPendingDocument(file),
          status: 'failed',
          error: validationError,
        };
        setDocuments((current) => [...current, failedDocument]);
        continue;
      }

      const pendingDocument = createPendingDocument(file);
      const controller = new AbortController();
      uploadControllersRef.current.set(pendingDocument.localId, controller);
      setDocuments((current) => [...current, pendingDocument]);

      uploadDocument(file, {
        signal: controller.signal,
        onUploadComplete: () => {
          setDocuments((current) =>
            current.map((document) =>
              document.localId === pendingDocument.localId
                ? { ...document, status: 'processing' }
                : document,
            ),
          );
        },
      })
        .then((processedDocument) => {
          setDocuments((current) =>
            current.map((document) =>
              document.localId === pendingDocument.localId
                ? { ...document, ...processedDocument, status: 'ready', error: '', insightsStatus: 'generating' }
                : document,
            ),
          );
          setActiveDocumentId((current) => current || processedDocument.documentId);
          requestInsights(processedDocument.documentId);
        })
        .catch((error) => {
          if (error.name !== 'AbortError') {
            setDocuments((current) =>
              current.map((document) =>
                document.localId === pendingDocument.localId
                  ? { ...document, status: 'failed', error: toFriendlyDocumentError(error) }
                  : document,
              ),
            );
          }
        })
        .finally(() => uploadControllersRef.current.delete(pendingDocument.localId));
    }
  }, [documents.length, requestInsights]);

  const removeDocument = useCallback((localId) => {
    const target = documents.find((document) => document.localId === localId);

    if (!target) {
      return;
    }

    uploadControllersRef.current.get(localId)?.abort();
    uploadControllersRef.current.delete(localId);
    if (target.documentId) {
      deleteDocument(target.documentId).catch(() => undefined);
    }

    const remaining = documents.filter((document) => document.localId !== localId);
    setDocuments(remaining);
    if (target.documentId === activeDocumentId) {
      setActiveDocumentId(
        remaining.find((document) => document.status === 'ready')?.documentId || null,
      );
    }
    if (!remaining.some((document) => document.status === 'ready')) {
      chatControllerRef.current?.abort();
      setMessages([]);
      setIsAnswering(false);
    }
  }, [activeDocumentId, documents]);

  const sendQuestion = useCallback(async (question) => {
    const prompt = question.trim();
    const documentIds = readyDocuments.map((document) => document.documentId);

    if (!prompt || documentIds.length === 0 || chatControllerRef.current) {
      return false;
    }

    const cachedSummary = cachedSummaryFor(readyDocuments, prompt);
    if (cachedSummary) {
      setMessages((current) => [...current,
        createMessage('user', prompt, { grounded: null }),
        createMessage('assistant', cachedSummary.answer, { grounded: true, sources: cachedSummary.sources, streamStatus: 'complete' }),
      ]);
      setChatError('');
      return true;
    }

    const userMessage = createMessage('user', prompt, { grounded: null });
    const assistantMessage = createMessage('assistant', '', {
      grounded: null,
      streamStatus: 'waiting',
    });
    setMessages((current) => [...current, userMessage, assistantMessage]);
    setChatError('');
    setIsAnswering(true);
    const controller = new AbortController();
    chatControllerRef.current = controller;
    let pendingText = '';
    let animationFrame = null;

    const requestFrame = globalThis.requestAnimationFrame
      || ((callback) => globalThis.setTimeout(callback, 16));
    const cancelFrame = globalThis.cancelAnimationFrame || globalThis.clearTimeout;

    const flushPendingText = () => {
      if (!pendingText) return;
      const text = pendingText;
      pendingText = '';
      animationFrame = null;
      setMessages((current) => updateMessage(current, assistantMessage.id, (message) => ({
        ...message,
        content: message.content + text,
        streamStatus: 'streaming',
      })));
    };

    const flushNow = () => {
      if (animationFrame !== null) cancelFrame(animationFrame);
      animationFrame = null;
      flushPendingText();
    };

    try {
      const history = messages
        .filter((message) => message.role === 'user' || message.grounded === true)
        .slice(-MAX_CONVERSATION_MESSAGES)
        .map(({ role, content }) => ({ role, content }));
      await streamDocumentQuestion(
        { prompt, documentIds, history },
        {
          signal: controller.signal,
          onEvent(event) {
            if (event.type === 'text') {
              pendingText += event.content || '';
              if (animationFrame === null) {
                animationFrame = requestFrame(flushPendingText);
              }
              return;
            }

            if (event.type === 'replace') {
              pendingText = '';
              if (animationFrame !== null) cancelFrame(animationFrame);
              animationFrame = null;
              setMessages((current) => updateMessage(current, assistantMessage.id, {
                content: event.content || '',
                streamStatus: 'streaming',
              }));
              return;
            }

            if (event.type === 'done') {
              flushNow();
              setMessages((current) => updateMessage(current, assistantMessage.id, {
                grounded: Boolean(event.grounded),
                sources: event.sources || [],
                streamStatus: 'complete',
              }));
            }
          },
        },
      );
    } catch (error) {
      flushNow();
      const wasCancelled = error.name === 'AbortError' || controller.signal.aborted;
      setMessages((current) => updateMessage(current, assistantMessage.id, (message) => ({
        ...message,
        streamStatus: wasCancelled ? 'cancelled' : 'interrupted',
      })));

      if (!wasCancelled) {
        if (error.code === 'DOCUMENT_NOT_FOUND') {
          setDocuments((current) =>
            current.map((document) =>
              document.status === 'ready'
                ? {
                    ...document,
                    status: 'failed',
                    error: 'This document session expired. Upload the file again.',
                  }
                : document,
            ),
          );
          setActiveDocumentId(null);
          setChatError('Your document session expired. Please upload the file again.');
        } else {
          setChatError('The answer was interrupted. You can retry your question.');
        }
      }
    } finally {
      flushNow();
      if (chatControllerRef.current === controller) chatControllerRef.current = null;
      setIsAnswering(false);
    }

    return true;
  }, [messages, readyDocuments]);

  const stopAnswering = useCallback(() => {
    chatControllerRef.current?.abort();
  }, []);

  return {
    apiStatus,
    documents,
    activeDocumentId,
    uploadError,
    messages,
    isAnswering,
    chatError,
    canChat: readyDocuments.length > 0,
    readyDocumentCount: readyDocuments.length,
    processFiles,
    removeDocument,
    selectDocument: setActiveDocumentId,
    activeDocument: documents.find((document) => document.documentId === activeDocumentId) || null,
    requestInsights,
    sendQuestion,
    stopAnswering,
  };
}
