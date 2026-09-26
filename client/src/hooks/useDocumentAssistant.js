import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { streamDocumentQuestion } from '../services/aiApi.js';
import { deleteDocument, uploadDocument } from '../services/documentApi.js';
import { getApiHealth } from '../services/healthApi.js';
import {
  getFileExtension,
  toFriendlyDocumentError,
  validateDocument,
} from '../utils/documents.js';
import { updateMessage } from '../utils/chatMessages.js';

const MAX_CONVERSATION_MESSAGES = 6;
const MAX_WORKSPACE_DOCUMENTS = 10;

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
  const uploadControllersRef = useRef(new Map());
  const chatControllerRef = useRef(null);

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
  }, []);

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
                ? { ...document, ...processedDocument, status: 'ready', error: '' }
                : document,
            ),
          );
          setActiveDocumentId((current) => current || processedDocument.documentId);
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
  }, [documents.length]);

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
    sendQuestion,
    stopAnswering,
  };
}
