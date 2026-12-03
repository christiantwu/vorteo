### Features

- Lean Factory can now run opt-in scheduled backlog triage on the primary Host, auto-labeling qualified trusted-author issues with `factory:ready` while routing third-party contributor or ambiguous issues to an owner confirmation question first.

## Maintenance review

Added optional `triage` settings to `.github/vorteo-factory.json`, deterministic trusted-author-only verification (`isTrustedAuthorOnly`), per-issue isolated zero-tool-effects evaluation with pinned-epoch cancellation, post-write TOCTOU rollback and dispatch fingerprint checks, crash-safe owner question persistence, and unit and security tests.
