import { documentConfig } from '../config/env.js';

const documents = new Map();
const documentComparisons = new Map();
const impactAnalyses = new Map();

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
    structuredExtraction: existing?.extractionDocumentHash === document.documentId ? existing.structuredExtraction : null,
    extractionDocumentHash: existing?.extractionDocumentHash === document.documentId ? existing.extractionDocumentHash : null,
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

export function getStructuredExtraction(documentId, documentHash) {
  const document = getDocument(documentId);
  return document?.extractionDocumentHash === documentHash ? document.structuredExtraction || null : null;
}

export function saveStructuredExtraction(documentId, documentHash, extraction) {
  const document = getDocument(documentId);
  if (!document) return null;
  document.structuredExtraction = extraction;
  document.extractionDocumentHash = documentHash;
  return extraction;
}

export function getDocumentComparison(documentAHash, documentBHash, version) {
  return documentComparisons.get(`${documentAHash}:${documentBHash}:${version}`) || null;
}

export function saveDocumentComparison(documentAHash, documentBHash, version, comparison) {
  documentComparisons.set(`${documentAHash}:${documentBHash}:${version}`, comparison);
  return comparison;
}
export const getImpactAnalysis=(a,b,comparisonVersion,impactVersion)=>impactAnalyses.get(`${a}:${b}:${comparisonVersion}:${impactVersion}`)||null;
export function saveImpactAnalysis(a,b,comparisonVersion,impactVersion,value){impactAnalyses.set(`${a}:${b}:${comparisonVersion}:${impactVersion}`,value);return value;}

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
  documentComparisons.clear();
  impactAnalyses.clear();
}
