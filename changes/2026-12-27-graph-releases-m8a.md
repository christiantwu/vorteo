### Features

- Add Milestone 8 Slice 8A (`packages/server/src/server/runs/releases/`): save-checked Beta, Promote, and Roll back release graphs, an atomic fail-closed per-ticket receipt fence (`receipt-fence.ts`), and a disconnected release action doer (`actions.ts`) that never retries an unknown side effect after a crash and routes it to explicit owner resolution.

## Maintenance review

- Scope: new isolated server modules under `packages/server/src/server/runs/releases/{graphs.ts,receipt-fence.ts,actions.ts,releases.test.ts}` and documentation in `docs/graph-engine.md`. Existing release executor (`factory/lean/delivery/executor.ts`), `merge-gate.ts`, `bootstrap.ts`, and `runs/daemon/open.ts` remain completely untouched; release actions stay disconnected from daemon startup.
- Compatibility & rollback: zero protocol, wire, or live daemon runtime changes.
- Evidence: end-to-end `RunDriver` tests for Beta, Promote (owner rejection + moved `main` guard), Roll back, crash-recovery `started`-receipt fencing (zero duplicate side effects + owner resolution routing), `completed`-receipt idempotent replay, symlinked-receipt refusal, `oxfmt`, `oxlint`, full workspace `typecheck`, and Gitleaks.
