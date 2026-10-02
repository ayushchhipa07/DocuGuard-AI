import { API_BASE_URL, ApiError, apiRequest } from './apiClient.js';

export const MAX_DOCUMENT_SIZE_BYTES = 5 * 1024 * 1024;

export function uploadDocument(file, { signal, onUploadComplete } = {}) {
  return new Promise((resolve, reject) => {
    const formData = new FormData();
    const request = new XMLHttpRequest();
    formData.append('file', file);
    request.open('POST', `${API_BASE_URL}/api/documents/upload`);
    request.responseType = 'json';
    request.upload.addEventListener('load', () => onUploadComplete?.());
    request.addEventListener('load', () => {
      const data = request.response;

      if (request.status >= 200 && request.status < 300 && data?.document) {
        resolve(data.document);
        return;
      }

      reject(
        new ApiError(
          data?.message || 'The document could not be processed.',
          request.status,
          data?.code,
        ),
      );
    });
    request.addEventListener('error', () => {
      reject(new ApiError('Cannot reach the server. Make sure the backend is running.', 0));
    });
    request.addEventListener('abort', () => {
      reject(new DOMException('The upload was cancelled.', 'AbortError'));
    });

    if (signal) {
      if (signal.aborted) {
        request.abort();
        return;
      }

      signal.addEventListener('abort', () => request.abort(), { once: true });
    }

    request.send(formData);
  });
}

export async function deleteDocument(documentId) {
  if (!documentId) {
    return;
  }

  await apiRequest(`/api/documents/${encodeURIComponent(documentId)}`, {
    method: 'DELETE',
  });
}

export async function generateDocumentInsights(documentId, { signal } = {}) {
  const data = await apiRequest(`/api/documents/${encodeURIComponent(documentId)}/insights`, {
    method: 'POST', signal,
  });
  return data.insights;
}

export async function extractStructuredData(documentId, { signal } = {}) {
  const data = await apiRequest(`/api/documents/${encodeURIComponent(documentId)}/extract`, {
    method: 'POST', signal,
  });
  return { ...data.extraction, cached: Boolean(data.cached) };
}

export async function compareDocuments(documentAId, documentBId, { signal } = {}) {
  const data = await apiRequest('/api/documents/compare', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ documentAId, documentBId }),
    signal,
  });
  return { ...data.comparison, cached: Boolean(data.cached) };
}

export async function analyzeDocumentChanges(documentAId, documentBId, { signal } = {}) {
  const data = await apiRequest('/api/documents/compare/impact', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ documentAId, documentBId }),
    signal,
  });
  return { ...data.impactAnalysis, cached: Boolean(data.cached) };
}

