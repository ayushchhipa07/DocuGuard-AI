# Contributing

This repository publishes selected parts of an ongoing document-intelligence
project. Read the [public-source boundaries](docs/architecture.md) before attempting
an end-to-end run. Do not reconstruct or publish withheld proprietary modules
without the owner's permission.

Open an issue for a reproducible, non-sensitive bug or a scoped proposal. Include
the affected module, expected behavior, actual behavior and a synthetic example.
Do not attach real customer documents, credentials or private evaluation datasets.
Report vulnerabilities using [SECURITY.md](SECURITY.md).

Keep pull requests focused. Preserve existing behavior, explain tradeoffs, and add
behavioral tests for substantive changes. Use Node.js 24 and npm workspaces. The
dependency-free checks documented in the README run without credentials. Broader
checks require installed dependencies and, for some paths, the withheld modules.
Evaluation/reindex commands may contact paid providers or mutate vector data;
inspect their effects before running them.

No repository-wide license grant is currently included. Confirm contribution and
reuse terms with the owner before submitting substantial code or redistributing it.
