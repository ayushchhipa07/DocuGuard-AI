# DocuGuard AI

Document intelligence and retrieval-augmented generation (RAG), with a React
workspace, Node.js/Express route and controller modules, PDF/DOCX/spreadsheet
processing, hybrid retrieval, and Qdrant integration.

> **Public-source status:** This is an ongoing project with a partial public
> implementation. `server/src/app.js` and `server/src/services/aiService.js`
> intentionally omit their implementations. The public checkout cannot start the
> complete API or reproduce end-to-end AI behavior. The run commands and full
> request flows below describe the complete application design and require those
> privately maintained modules. No public live demo has been verified.

## What the public source demonstrates

| Area | Source available for review |
| --- | --- |
| Workspace | React upload, chat, Insights, Structured data and Compare interfaces; SSE client and cancellation handling |
| Ingestion | PDF, DOCX, XLSX, XLS and XLSM parsers; normalization, structure detection and chunking |
| Retrieval | OpenAI embedding client, Qdrant integration, lexical candidates, semantic candidate merging and deterministic reranking |
| Evidence | Context bounds, citation metadata, answer-value validation and grounding utilities |
| Document tools | Insights, extraction, comparison and impact-analysis modules and route declarations; provider-dependent paths require the withheld AI service |
| Evaluation | Dataset hashing, immutable local JSON persistence, baseline/current report comparison and test fixtures |

This is evidence of implemented modules, not a claim that all features can be run
from this public snapshot. See [architecture and public-source boundaries](docs/architecture.md).

## Reproducible public checks

With Node.js 24, these checks need no package installation, API keys, or live services:

```sh
npm run test --workspace=client
node --test server/test/answerValidationService.test.js server/test/ragEvaluationDatasetService.test.js
```

On 4 December 2026, these commands passed 20 client tests and 10 focused backend
utility tests. Several client tests inspect source structure; these results do not
establish browser accessibility or full application correctness. Full backend tests,
lint and builds were not executed in that audit. The source-check workflow covers
only dependency-free tests and JavaScript syntax; it is not a deployment gate.

## Project structure

```text
client/src/       React components, workspace state, API clients and rendering utilities
client/test/      Client utility and source-contract tests
server/src/      Controllers, parsers, retrieval, evaluation and document services
server/test/     Unit and route tests, including tests requiring withheld modules
server/scripts/  Evaluation and reindex commands; some use paid/live services
docs/            Architecture and technical reference material
```

Document chunks are embedded once during ingestion and stored in Qdrant. Each
question is embedded once and searched only against the selected document IDs;
only relevant, threshold-qualified chunks are sent to the LLM.

## Architecture

```text
Upload
Browser -> React -> multipart/form-data -> upload middleware
        -> document controller -> format parser -> text normalizer
        -> structure-aware deterministic chunker -> embedding service -> Qdrant vector store
        -> ephemeral in-memory metadata/context repository

Question
Browser -> prompt + documentIds + bounded history -> AI controller
        -> follow-up-aware retrieval query -> one query embedding
        -> filtered Qdrant semantic candidates + local lexical candidates
        -> deterministic reranker -> deduplicated, bounded context builder
        -> strict relevance gate (no match = no LLM request)
        -> context-limited OpenAI Responses request
        -> grounded-answer validator -> answer + real sources
```

Uploaded files are processed in memory and are never written to a public or
permanent filesystem location. Parsed document context expires from the
backend's in-memory repository and is also removed when the UI resets it.

## Requirements

- Node.js 20.19.x, 22.13.x or later 22.x, or 24+
- npm 10 or newer
- Qdrant reachable from the backend (local server or Qdrant Cloud)

## Install and run the complete application

**These instructions require the privately maintained API bootstrap and AI service.
Installing dependencies alone does not make the public checkout runnable.**

From the repository root:

```bash
npm install
npm run dev
```

Or run the applications separately:

```bash
npm run dev:server
npm run dev:client
```

- Frontend: http://localhost:5173
- Backend: http://localhost:3000
- Health endpoint: http://localhost:3000/api/health

Vite proxies `/api` requests to Express in development. For a split-origin
deployment, configure `VITE_API_BASE_URL` and add an explicit backend CORS
allowlist as part of the deployment infrastructure.

## Environment configuration

The backend loads `server/.env`. Never commit this file. Copy
`server/.env.example` and provide a server-side API key and an available model.

| Variable | Development default | Purpose |
| --- | ---: | --- |
| `LOG_LEVEL` | `info` | Minimum structured log level (`debug`, `info`, `warn`, or `error`) |
| `LOG_TO_FILE` | `true` | Write privacy-safe JSON Lines logs to disk |
| `LOG_TO_CONSOLE` | `true` | Mirror structured logs to the process console |
| `LOG_DIRECTORY` | `server/logs` | Log output directory; configurable for mounted production storage |
| `LOG_MAX_FILE_SIZE_MB` | `20` | Rotate the active daily log after this size |
| `LOG_RETENTION_DAYS` | `14` | Remove application log files older than this period |
| `EMBEDDING_MODEL` | `text-embedding-3-small` | Server-side embedding model |
| `EMBEDDING_BATCH_SIZE` | `128` | Maximum inputs in one embedding request |
| `QDRANT_URL` | `http://localhost:6333` | Backend-only Qdrant endpoint |
| `QDRANT_API_KEY` | blank | Optional local/cloud Qdrant credential |
| `QDRANT_COLLECTION_NAME` | `docuguard_chunks` | Chunk vector collection |
| `QDRANT_REQUEST_TIMEOUT_MS` | `10000` | Qdrant client request timeout |
| `RAG_TOP_K` | `4` | Maximum semantic matches requested from Qdrant |
| `RAG_SCORE_THRESHOLD` | `0.35` | Minimum cosine similarity accepted |
| `RAG_DEBUG` | `false` | Safe retrieval diagnostics for development |
| `RAG_HYBRID_ENABLED` | `true` | Add lightweight lexical candidates to vector search |
| `RAG_CANDIDATE_K` | `8` | Candidate pool size before final context selection |
| `RAG_LEXICAL_THRESHOLD` | `0.5` | Minimum score for a lexical-only candidate |
| `HYBRID_SEARCH_ENABLED` | `true` | Preferred switch for semantic + lexical retrieval |
| `HYBRID_SEMANTIC_WEIGHT` | `0.7` | Weight applied to normalized semantic scores |
| `HYBRID_LEXICAL_WEIGHT` | `0.3` | Weight applied to normalized lexical scores |
| `HYBRID_SEMANTIC_TOP_K` | `8` | Semantic candidate limit |
| `HYBRID_LEXICAL_TOP_K` | `8` | Lexical candidate limit |
| `HYBRID_FINAL_TOP_K` | `8` | Merged candidate limit before context selection |
| `RERANK_ENABLED` | `true` | Enable deterministic semantic/lexical reranking |
| `RERANK_TOP_K` | `8` | Maximum merged candidates retained after reranking |
| `RERANK_HYBRID_WEIGHT` | `0.7` | Weight for the normalized hybrid retrieval score |
| `RERANK_COVERAGE_WEIGHT` | `0.15` | Weight for unique query-term coverage |
| `RERANK_EXACT_WEIGHT` | `0.1` | Weight for query-derived exact values and phrases |
| `RERANK_METADATA_WEIGHT` | `0.05` | Weight for heading/section query coverage |
| `RAG_FINAL_CONTEXT_TOP_K` | `4` | Maximum reranked chunks eligible for final context |
| `DOCUMENT_MAX_FILE_SIZE_MB` | `5` | Maximum compressed upload size |
| `DOCUMENT_CHUNK_SIZE` | `1800` | Target characters per chunk |
| `DOCUMENT_CHUNK_OVERLAP` | `200` | Characters repeated between chunks |
| `MAX_CONTEXT_CHUNKS` | `4` | Maximum chunks sent to the LLM |
| `MAX_CONTEXT_CHARACTERS` | `6000` | Maximum retrieved context characters |
| `RAG_MAX_CONTEXT_TOKENS` | `1500` | Approximate final context token budget |
| `MAX_CONVERSATION_MESSAGES` | `6` | Recent user/assistant messages sent |
| `RAG_MAX_HISTORY_MESSAGES` | `6` | Preferred bounded-history setting |
| `MAX_DOCUMENTS_PER_QUERY` | `10` | Maximum documents searched per question |
| `MIN_RELEVANCE_SCORE` | `0.3` | Minimum query-term coverage before an LLM call |
| `MIN_GROUNDING_COVERAGE` | `0.55` | Minimum answer evidence coverage |
| `DOCUMENT_TTL_MINUTES` | `60` | Ephemeral document lifetime |
| `MAX_STORED_DOCUMENTS` | `100` | Process-local document cap |
| `MAX_EXTRACTED_CHARACTERS` | `1000000` | Normalized extraction safety cap |
| `EXCEL_MAX_SHEETS` | `50` | Maximum worksheets per workbook |
| `EXCEL_MAX_ROWS_PER_SHEET` | `50000` | Maximum used rows per worksheet |
| `EXCEL_MAX_COLUMNS_PER_SHEET` | `256` | Maximum used columns per worksheet |
| `EXCEL_MAX_CELLS` | `500000` | Maximum populated/used workbook cells |
| `EXCEL_MAX_ZIP_ENTRIES` | `10000` | Maximum OOXML archive entries |
| `EXCEL_MAX_UNCOMPRESSED_MB` | `50` | Maximum expanded OOXML size |
| `EXCEL_MAX_FORMULA_LENGTH` | `2000` | Maximum stored formula text length |
| `MAX_OUTPUT_TOKENS` | `350` | Maximum generated output tokens |
| `AI_REQUEST_TIMEOUT_MS` | `30000` | Provider request timeout |
| `AI_MAX_RETRIES` | `2` | SDK retry limit |

Check loaded non-secret configuration without printing the API key:

```bash
npm run config:check --workspace=server
```

## Production diagnostics

The API writes newline-delimited JSON records to
`server/logs/docuguard-YYYY-MM-DD.log` by default. Logs rotate by date and size,
expire after the configured retention period, and are ignored by Git. Every
HTTP response includes an `X-Request-Id` header; use that value to locate the
matching request, retrieval, validation, or provider-error records.

Prompt text, generated answers, document content, credentials, cookies, and
authorization values are redacted. Diagnostic records contain operational
metadata such as response status, latency, retrieval context count, validation
reason codes, grounding coverage, and safe error classifications. Point
`LOG_DIRECTORY` at durable mounted storage in a production deployment; do not
serve the log directory through the frontend or a static file server.

## API

Upload one PDF, DOCX, XLSX, XLS, or XLSM document (maximum 5 MB by default):

```bash
curl -X POST http://localhost:3000/api/documents/upload \
  -F "file=@/path/to/employee-policy.pdf;type=application/pdf"
```

The response is sent only after every chunk has been embedded and indexed. It
contains safe document metadata and a content-derived `documentId`; extracted
text, chunks, embeddings, and credentials are not returned to the browser.

```json
{
  "success": true,
  "document": {
    "documentId": "generated-id",
    "filename": "employee-policy.pdf",
    "size": 12345,
    "format": "pdf",
    "mimeType": "application/pdf",
    "characterCount": 8500,
    "pageCount": 4,
    "chunkCount": 6,
    "embeddingsReady": true,
    "vectorsReady": true
  }
}
```

Ask a question using one or more document IDs:

```bash
curl -X POST http://localhost:3000/api/ai/chat \
  -H "Content-Type: application/json" \
  -d '{"prompt":"What is the notice period?","documentIds":["generated-id"],"history":[]}'
```

```json
{
  "success": true,
  "answer": "The document states that the notice period is 30 days.",
  "grounded": true,
  "sources": [
    {
      "documentId": "generated-id",
      "filename": "employee-policy.pdf",
      "chunkId": "generated-id:chunk:2",
      "page": 4
    }
  ]
}
```

DOCX sources return `page: null` because Word files do not contain reliable
fixed page numbers. The application never invents page references.
Excel sources return application-owned `sheetName`, row range, and column range
metadata. XLSM files are read as workbook data only; VBA is never executed.
For exact spreadsheet questions, the server first uses the parsed workbook cell
graph instead of an LLM: it matches the requested label, follows adjacent or
header-selected cells, and returns the exact source range. This is schema-free
and supports independent key/value blocks, first-row data, and multi-period
financial rows such as P&L and balance sheets without maintaining a list of
business-specific field names. Aggregate and comparison questions continue
through the deterministic calculation path so a label such as `Total Assets`
does not conflict with a request to total a numeric column.

Hybrid scores are calculated after independently normalizing semantic and
lexical candidate scores:

```text
hybridScore =
  HYBRID_SEMANTIC_WEIGHT * normalizedSemanticScore
  + HYBRID_LEXICAL_WEIGHT * normalizedLexicalScore
```

The lightweight lexical layer searches the already retained document chunks.
It combines normalized term coverage with generic boosts for quoted phrases,
amounts, dates, dotted clause/version numbers, and alphanumeric identifiers.
It contains no maintained domain-keyword dictionary. If lexical retrieval is
unavailable, semantic results continue to work; semantic provider failures are
returned through the existing controlled retrieval errors.

The deterministic reranker does not search documents or call an LLM. It only
orders authorized hybrid candidates using this formula:

```text
rerankScore =
  RERANK_HYBRID_WEIGHT * hybridScore
  + RERANK_COVERAGE_WEIGHT * uniqueQueryCoverage
  + RERANK_EXACT_WEIGHT * exactPhraseOrValueCoverage
  + RERANK_METADATA_WEIGHT * headingAndSectionCoverage
```

Coverage is set-based, so repeating one keyword cannot accumulate extra score.
Equal scores use explicit chunk/document identity tie-breakers for deterministic
ordering. Candidate retrieval and reranked metrics are reported separately by
the evaluation service.

When retrieval finds no sufficiently relevant content, the API does not call
OpenAI and returns `grounded: false` with an empty `sources` array. Greetings
also use a controlled local response. These application-level checks prevent
general-knowledge and unrelated coding answers even if the model could answer
them from pretraining.

## RAG evaluation

The evaluation layer in `server/src/services/ragEvaluationService.js` is kept
separate from the request path. It generates document-specific cases from the
provided chunks, executes caller-supplied production retrieval and answer
functions, and reports Recall@1/3/5, MRR, answer accuracy, grounded-answer
rate, abstention accuracy, false-answer rate, source accuracy, and failures.
Metrics without meaningful ground truth are reported as `N/A`.

Generated evaluation cases are test data only. They are never added to prompts,
retrieval rules, or production keyword maps. The report-comparison helper marks
metric regressions between two runs, with false-answer rate treated as a
lower-is-better metric. Automated answer and grounding checks are useful
heuristics, not proof of universal correctness.

With configured OpenAI and Qdrant services, run the reproducible three-document
smoke evaluation with:

```bash
npm run eval:rag:smoke --workspace=server
```

This command makes paid provider calls, prints case-level evidence and metrics,
and removes its temporary Qdrant vectors when it finishes. Its legal,
technical, and financial fixtures exist only in the evaluation script.

Evaluate any supported local document using the real parser, embedding,
Qdrant, hybrid retrieval, answer, and grounding services:

```bash
npm run evaluate:rag --workspace=server -- --file C:\path\to\document.pdf
```

### RAG Evaluation V2

Evaluation V2 generates evidence-first, document-agnostic cases from the actual
chunks, saves them with a content hash, and reuses exactly the same cases for
baseline and reranked runs. Generated JSON is intentionally human-reviewable.

```powershell
npm run evaluate:rag:generate -- --file C:\path\to\document.pdf
npm run evaluate:rag:list
npm run evaluate:rag:show -- --dataset <dataset-id>
npm run evaluate:rag:baseline -- --dataset <dataset-id>
npm run evaluate:rag:reranked -- --dataset <dataset-id>
npm run evaluate:rag:compare -- --dataset <dataset-id>
```

`RAG_EVAL_CASES_PER_DOCUMENT` controls the requested maximum. Small documents
may produce fewer valid cases. `RAG_EVAL_MAX_RECALL_DROP` controls the optional
Recall regression tolerance. A dataset is rejected as stale when its document
content hash no longer matches. Metrics describe only the saved evaluation
dataset and document version; they are not a claim of universal accuracy.

Datasets are stored under `server/evaluation/datasets`. They contain an
evaluation-only snapshot of the exact extracted chunks so a dataset can be
replayed by ID without retaining the original upload. Versioned baseline,
current, and comparison reports are stored under
`server/evaluation/reports/<dataset-id>`. These local artifacts are ignored by
Git. Files are created exclusively and are never silently overwritten.

## Reindex retained documents

With the backend running, reindex every document still present in its ephemeral
repository:

```bash
npm run reindex --workspace=server
```

Or select one or more document IDs:

```bash
npm run reindex --workspace=server -- --document-id <document-id>
```

Reindexing preserves document and chunk identities and uses deterministic
Qdrant vector IDs, so repeated runs replace the same points instead of creating
duplicates. Because original upload bytes are intentionally not retained, this
command re-embeds the canonical extracted chunks. Full re-extraction after a
parser change requires persistent encrypted original-file storage, which is not
part of the current ephemeral architecture.

## Verify

Run lint, all backend tests, and the production frontend build:

```bash
npm run check
```

Individual commands:

```bash
npm run lint
npm run test
npm run build
```

## Current limitations

- The document repository is process-local memory, so documents disappear on a
  server restart and are not shared between multiple API instances.
- Hybrid retrieval uses Qdrant dense-vector candidates and a lightweight
  process-local lexical layer. The lexical index is not shared across backend
  instances because document storage is currently process-local.
- General whole-document summaries use only the configured context limit and
  may not cover every section of a long document.
- Image-only/scanned PDFs are detected and rejected clearly; OCR is not yet
  implemented.
- Structure detection is deterministic and heuristic. It preserves pages and
  discovers common headings, numbered clauses, lists, and table-like rows, but
  complex PDF layouts and merged DOCX table cells may still lose relationships.
- PDF pages are preserved when the parser provides page information. DOCX
  headings, lists, and tables depend on the fidelity of the current Mammoth
  text extraction and do not provide stable page numbers.
- Spreadsheet regions are detected from contiguous populated rows and columns.
  Formula text and cached values are readable, but formulas and VBA are never
  executed or recalculated. Password-protected workbooks are not supported.
- Evaluation questions are model-generated and can themselves be invalid. The
  evaluator flags answerable negative cases and excludes them from safety
  metrics, but a larger reviewed benchmark is still required for release
  decisions.
- Authentication, per-user authorization, distributed rate limiting, and
  persistent document policies are required before public multi-user hosting.
