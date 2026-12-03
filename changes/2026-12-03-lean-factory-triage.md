### Features

- Lean Factory can now run opt-in scheduled backlog triage on the primary Host, auto-labeling qualified trusted-author issues with `factory:ready` while routing third-party contributor or ambiguous issues to an owner confirmation question first.

## Maintenance review

Added optional `triage` settings to `.github/vorteo-factory.json`, deterministic trusted-author-only verification (`isTrustedAuthorOnly`), a confined zero-tool-effects triage evaluator, revision-pinned owner approval reconciliation, and unit and security tests.
