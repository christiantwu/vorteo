### Features

- Lean Factory can now run opt-in scheduled backlog triage on the primary Host, auto-labeling qualified trusted-author issues with `factory:ready` while routing third-party contributor or ambiguous issues to an owner confirmation question first.

## Maintenance review

Added optional `triage` settings to `.github/vorteo-factory.json`, deterministic trusted-author-only verification (`isTrustedAuthorOnly`), per-issue isolated zero-tool-effects evaluation bound to authoritative intake policy revisions (preserving stable rehearsal intake fencing while invalidating live passes across unseen authority bounces) with pre-POST admission fencing, two-phase GitHub-shared plus local revision-bound approval markers keyed by fingerprint-bound `operationId` and `priorReadyLabelCount` with exact marker-snapshot recovery checks and primary-fenced rollback, GitHub-driven cross-Host pending finalization recovery that excludes pre-pending same-second label events while honoring subsequent owner manual relabels, fail-closed backward comment-history pagination, read-only dispatch and Builder brief verification with primary-fenced stale-label cleanup, crash-safe owner question persistence, and unit and security tests.
