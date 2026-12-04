# Security

This is an ongoing project with partial public source. The omitted API bootstrap
and AI provider layer prevent a complete security assessment. No supported release
or production security guarantee is declared.

## Reporting a vulnerability

Send a minimal, redacted report to **ayushchhipa7@gmail.com**, the contact published
on the owner's portfolio. Include the affected commit, file or endpoint, expected
boundary, reproduction with synthetic data, and potential impact. Do not post
credentials, private documents or exploit details in a public issue. No response
time or bounty is promised.

## Data and configuration

- Keep API keys server-side; commit only placeholder environment examples.
- Treat uploaded/retrieved text as untrusted input and preserve document ownership
  checks independently of model prompts or retrieval relevance.
- Qdrant and evaluation JSON can contain extracted document text. Protect access,
  backups, retention and deletion; process-local expiry is not universal erasure.
- Authentication, authorization and resource limits must be verified before public
  multi-user hosting. An unpredictable document ID is not an access-control policy.
- If a credential enters Git history, revoke or rotate it with its provider first.
  Removing the latest file is insufficient. Coordinate any history cleanup with
  repository users and obtain explicit owner approval before rewriting history.
