import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { streamDocumentQuestion } from '../services/aiApi.js';
import {
  analyzeDocumentChanges,
  compareDocuments,
  deleteDocument,
  extractStructuredData,
  generateDocumentInsights,
  uploadDocument,
} from '../services/documentApi.js';
import { getApiHealth } from '../services/healthApi.js';
import {
  getFileExtension,
  toFriendlyDocumentError,
  validateDocument,
} from '../utils/documents.js';
import { updateMessage } from '../utils/chatMessages.js';

const MAX_CONVERSATION_MESSAGES = 6;
const MAX_WORKSPACE_DOCUMENTS = 10;
const UPLOAD_ERROR_TIMEOUT_MS = 10_000;
const LEGACY_WORKSPACE_STORAGE_KEYS = [
  'docuguard.workspace.documents.v1',
  'docuguard.workspace.activeDocument.v1',
];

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
  const [documents, setDocuments] = useState([]);
  const [activeDocumentId, setActiveDocumentId] = useState(null);
  const [uploadError, setUploadError] = useState('');
  const [messages, setMessages] = useState([]);
  const [isAnswering, setIsAnswering] = useState(false);
  const [chatError, setChatError] = useState('');
  const [comparison, setComparison] = useState({ status: 'idle', result: null, error: '' });
  const [impact, setImpact] = useState({ status: 'idle', result: null, error: '' });
  const uploadControllersRef = useRef(new Map());
  const chatControllerRef = useRef(null);
  const insightControllersRef = useRef(new Map());
  const extractionControllersRef = useRef(new Map());
  const comparisonControllerRef = useRef(null);
  const impactControllerRef = useRef(null);
  const uploadErrorTimerRef = useRef(null);

  const dismissUploadError = useCallback(() => {
    if (uploadErrorTimerRef.current !== null) {
      globalThis.clearTimeout(uploadErrorTimerRef.current);
      uploadErrorTimerRef.current = null;
    }
    setUploadError('');
  }, []);

  const showUploadError = useCallback((message) => {
    if (uploadErrorTimerRef.current !== null) {
      globalThis.clearTimeout(uploadErrorTimerRef.current);
    }
    setUploadError(message);
    uploadErrorTimerRef.current = globalThis.setTimeout(() => {
      setUploadError('');
      uploadErrorTimerRef.current = null;
    }, UPLOAD_ERROR_TIMEOUT_MS);
  }, []);

  useEffect(() => {
    const controller = new AbortController();

    // Documents live only in temporary server memory. Clear metadata written by
    // older builds so a reload never presents an expired document as available.
    for (const key of LEGACY_WORKSPACE_STORAGE_KEYS) localStorage.removeItem(key);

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
    for (const controller of extractionControllersRef.current.values()) controller.abort();
    comparisonControllerRef.current?.abort();
    impactControllerRef.current?.abort();
    if (uploadErrorTimerRef.current !== null) {
      globalThis.clearTimeout(uploadErrorTimerRef.current);
    }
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
      if (error.name !== 'AbortError') {
        if (error.code === 'DOCUMENT_NOT_FOUND') {
          setDocuments((current) => current.filter((document) => document.documentId !== documentId));
          setActiveDocumentId((current) => current === documentId ? null : current);
          showUploadError('This temporary document expired. Please upload it again to generate insights.');
        } else {
          setDocuments((current) => current.map((document) => document.documentId === documentId
            ? { ...document, insightsStatus: 'failed', insightsError: error.message || 'Insights could not be generated.' } : document));
        }
      }
    } finally { insightControllersRef.current.delete(documentId); }
  }, [showUploadError]);

  const requestExtraction = useCallback(async (documentId) => {
    if (!documentId || extractionControllersRef.current.has(documentId)) return;
    const controller = new AbortController();
    extractionControllersRef.current.set(documentId, controller);
    setDocuments((current) => current.map((document) => document.documentId === documentId
      ? { ...document, extractionStatus: 'generating', extractionError: '' } : document));
    try {
      const extraction = await extractStructuredData(documentId, { signal: controller.signal });
      setDocuments((current) => current.map((document) => document.documentId === documentId
        ? { ...document, extraction, extractionStatus: 'ready', extractionError: '' } : document));
    } catch (error) {
      if (error.name !== 'AbortError') {
        setDocuments((current) => current.map((document) => document.documentId === documentId
          ? { ...document, extractionStatus: 'failed', extractionError: error.message || 'Structured extraction could not be completed.' }
          : document));
      }
    } finally {
      extractionControllersRef.current.delete(documentId);
    }
  }, []);

  const requestComparison = useCallback(async (documentAId, documentBId) => {
    comparisonControllerRef.current?.abort();
    const controller = new AbortController();
    comparisonControllerRef.current = controller;
    setComparison({ status: 'loading', result: null, error: '' });
    try {
      const result = await compareDocuments(documentAId, documentBId, { signal: controller.signal });
      setComparison({ status: 'ready', result, error: '' });
    } catch (error) {
      if (error.name !== 'AbortError') setComparison({ status: 'failed', result: null,
        error: error.message || 'The documents could not be compared.' });
    } finally {
      if (comparisonControllerRef.current === controller) comparisonControllerRef.current = null;
    }
  }, []);

  const requestImpact = useCallback(async (documentAId, documentBId) => {
    impactControllerRef.current?.abort();
    const controller = new AbortController();
    impactControllerRef.current = controller;
    setImpact({ status: 'loading', result: null, error: '' });
    try {
      const result = await analyzeDocumentChanges(documentAId, documentBId, { signal: controller.signal });
      setImpact({ status: 'ready', result, error: '' });
    } catch (error) {
      if (error.name !== 'AbortError') setImpact({ status: 'failed', result: null,
        error: error.message || 'Change impact could not be analyzed.' });
    } finally {
      if (impactControllerRef.current === controller) impactControllerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (activeDocumentId && documents.some((document) => document.documentId === activeDocumentId)) return;
    setActiveDocumentId(documents.find((document) => document.status === 'ready')?.documentId || null);
  }, [activeDocumentId, documents]);

  const readyDocuments = useMemo(
    () => documents.filter((document) => document.status === 'ready'),
    [documents],
  );

  const processFiles = useCallback(async (fileList) => {
    const files = [...(fileList || [])];

    if (files.length === 0) {
      return;
    }

    dismissUploadError();
    const remainingSlots = Math.max(0, MAX_WORKSPACE_DOCUMENTS - documents.length);
    const acceptedFiles = files.slice(0, remainingSlots);

    if (acceptedFiles.length < files.length) {
      showUploadError(`A workspace can contain up to ${MAX_WORKSPACE_DOCUMENTS} documents.`);
    }

    for (const file of acceptedFiles) {
      const validationError = validateDocument(file);

      if (validationError) {
        showUploadError(validationError);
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
                ? { ...document, ...processedDocument, status: 'ready', error: '', insightsStatus: 'idle', extractionStatus: 'idle' }
                : document,
            ),
          );
          setActiveDocumentId((current) => current || processedDocument.documentId);
        })
        .catch((error) => {
          if (error.name !== 'AbortError') {
            setDocuments((current) => current.filter((document) => (
              document.localId !== pendingDocument.localId
            )));
            showUploadError(toFriendlyDocumentError(error));
          }
        })
        .finally(() => uploadControllersRef.current.delete(pendingDocument.localId));
    }
  }, [dismissUploadError, documents.length, showUploadError]);

  const removeDocument = useCallback((localId) => {
    const target = documents.find((document) => document.localId === localId);

    if (!target) {
      return;
    }

    uploadControllersRef.current.get(localId)?.abort();
    uploadControllersRef.current.delete(localId);
    if (target.documentId) {
      deleteDocument(target.documentId).catch(() => undefined);
      insightControllersRef.current.get(target.documentId)?.abort();
      insightControllersRef.current.delete(target.documentId);
      extractionControllersRef.current.get(target.documentId)?.abort();
      extractionControllersRef.current.delete(target.documentId);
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
    if ([comparison.result?.documentA?.documentId, comparison.result?.documentB?.documentId].includes(target.documentId)) {
      setComparison({ status: 'idle', result: null, error: '' });
    }
    if ([impact.result?.documentA?.documentId, impact.result?.documentB?.documentId].includes(target.documentId)) {
      setImpact({ status: 'idle', result: null, error: '' });
    }
  }, [activeDocumentId, comparison.result, documents, impact.result]);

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
    dismissUploadError,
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
    requestExtraction,
    comparison,
    impact,
    requestComparison,
    requestImpact,
    sendQuestion,
    stopAnswering,
  };
}
