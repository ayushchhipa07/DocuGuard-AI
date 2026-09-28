import { documentConfig } from '../config/env.js';

const documents = new Map();

function removeExpiredDocuments(now = Date.now()) {
  for (const [documentId, document] of documents) {
    if (document.expiresAt <= now) {
      documents.delete(documentId);
    }
  }
}

export function saveDocument(document) {
  removeExpiredDocuments();

  const existing = documents.get(document.documentId);

  while (documents.size >= documentConfig.maxStoredDocuments) {
    const oldestDocumentId = documents.keys().next().value;
    documents.delete(oldestDocumentId);
  }

  const storedDocument = {
    ...document,
    insights: existing?.insightDocumentHash === document.documentId ? existing.insights : null,
    insightDocumentHash: existing?.insightDocumentHash === document.documentId ? existing.insightDocumentHash : null,
    expiresAt:
      Date.now() + documentConfig.documentTtlMinutes * 60 * 1_000,
  };

  documents.set(document.documentId, storedDocument);
  return storedDocument;
}

export function getDocumentInsights(documentId, documentHash) {
  const document = getDocument(documentId);
  return document?.insightDocumentHash === documentHash ? document.insights || null : null;
}

export function saveDocumentInsights(documentId, documentHash, insights) {
  const document = getDocument(documentId);
  if (!document) return null;
  document.insights = insights;
  document.insightDocumentHash = documentHash;
  return insights;
}

export function getDocument(documentId) {
  removeExpiredDocuments();
  return documents.get(documentId) || null;
}

export function getDocuments(documentIds) {
  removeExpiredDocuments();
  return documentIds.map((documentId) => documents.get(documentId) || null);
}

export function listDocuments() {
  removeExpiredDocuments();
  return [...documents.values()];
}

export function deleteDocument(documentId) {
  return documents.delete(documentId);
}

export function clearDocumentRepository() {
  documents.clear();
}
