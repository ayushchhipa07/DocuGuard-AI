# Architecture and public-source boundaries

DocuGuard AI is an ongoing document-intelligence project. This document describes
the modules present in the public snapshot and identifies the integration boundary
that prevents an independent end-to-end run.

## Components

| Component | Responsibility | Public evidence |
| --- | --- | --- |
| React workspace | Upload selection, chat, document tools, source display, streamed responses | `client/src/pages/DocumentAssistantPage.jsx`, components, hooks and service clients |
| API layer | Document and chat route declarations; request handling | `server/src/routes/`, `server/src/controllers/` |
| Ingestion | Format/signature checks, parsers, text normalization, structure and chunking | `documentService.js`, `parsers/`, `documentStructureService.js`, `documentChunker.js` |
| Embeddings and vector store | Embedding requests and document-filtered Qdrant operations | `embeddingService.js`, `vectorStoreService.js` |
| Retrieval | Lexical candidate scoring, hybrid merging, deterministic ranking and bounded context | `retrievalService.js`, `rerankingService.js`, `contextBuilder.js` |
| Answer checks | Evidence sufficiency, exact-value checks, source mapping and grounding heuristics | `answerValidationService.js`, `groundingService.js` |
| Evaluation | Content hashes, saved datasets, exclusive JSON writes and report comparison | `ragEvaluationDatasetService.js`, `ragEvaluationService.js` |

Service filenames in this table are under `server/src/services/` unless stated otherwise.

## Intended request flow

```text
React upload -> document routes/controller -> signature checks and parser
  -> normalized, structured chunks -> embeddings -> Qdrant
  -> process-local document metadata

Question + selected document IDs -> chat controller
  -> semantic/lexical candidates -> deterministic reranking -> bounded context
  -> relevance/evidence checks -> AI provider boundary -> answer checks + citations
```

The system is designed to ground answers in selected documents. Retrieval filters
and application-level checks reduce unsupported responses; they do not prove that
every answer is correct or make document IDs an authorization mechanism.

## Explicitly withheld components

- `server/src/app.js` contains only an omission notice and exports no `createApp`.
- `server/src/services/aiService.js` contains only an omission notice and exports no
  provider service functions.

`server/src/server.js` imports `createApp`; several controllers and document tools
import the missing AI service exports. Those paths cannot run as published. The
omission notices mention a private deployment, but this repository supplies no
verified public demonstration URL. A reviewer should distinguish visible module
implementation from behavior that still needs private integration evidence.

## Storage and data lifetime

Document and derived-tool caches are process-local maps in `documentRepository.js`.
They are not a durable relational database or shared multi-instance store. Qdrant
holds indexed chunk data; evaluation datasets can also contain extracted text in
local JSON. Treat both as document-bearing storage. Document-cache expiry must not
be interpreted as proof that every vector or evaluation snapshot has been erased.
Define and test explicit retention/deletion policies before accepting sensitive data.

## Public API surface

The frontend clients use an `/api` prefix. Route declarations describe:

| Method | Intended path | Purpose |
| --- | --- | --- |
| POST | `/api/documents/upload` | Ingest one supported file |
| DELETE | `/api/documents/:documentId` | Remove a document |
| POST | `/api/documents/reindex` | Reindex retained documents |
| POST | `/api/documents/:documentId/insights` | Generate document insights |
| POST | `/api/documents/:documentId/extract` | Structured extraction |
| POST | `/api/documents/compare` | Compare two documents |
| POST | `/api/documents/compare/impact` | Analyze change impact |
| POST | `/api/ai/chat` | Ask a document question |
| POST | `/api/ai/chat/stream` | Stream an answer |

The omitted application bootstrap prevents verification of the final Express mounts
and global middleware. These are intended contracts, not verified live endpoints.

## Deployment and security boundaries

Public multi-user deployment requires demonstrated authentication, per-document
ownership enforcement, resource/rate limits, CORS policy, durable retention rules,
and access-controlled vector/evaluation storage. The public bootstrap omission
prevents auditing global middleware. Do not treat proprietary omissions as security
controls or describe this public snapshot as production ready.

## Verification and next work

The dependency-free client suite and answer-validation/evaluation-persistence tests
can be run independently. Full integration, provider behavior, retrieval quality,
load behavior, UI accessibility and complete deletion semantics require additional
evidence. A future runnable public demo should use a deliberately scoped provider
adapter or synthetic fixtures, with explicit owner approval to publish it.
