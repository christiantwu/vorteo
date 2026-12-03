### Features

- Lean Factory can now run opt-in scheduled backlog triage on the primary Host, auto-labeling qualified trusted-author issues with `factory:ready` while routing third-party contributor or ambiguous issues to an owner confirmation question first.

## Maintenance review

Added optional `triage` settings to `.github/vorteo-factory.json`, deterministic trusted-author-only verification (`isTrustedAuthorOnly`), per-issue isolated zero-tool-effects evaluation with lifecycle authority-generation cancellation, revision-bound approval fingerprints with provenance verified on the exact Builder brief snapshot, crash-safe owner question persistence, and unit and security tests.
