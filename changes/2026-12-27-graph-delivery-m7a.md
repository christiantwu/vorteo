### Features

- Add Milestone 7 Slice 7A (`packages/server/src/server/runs/delivery/`): staged Vorteo delivery graph builders (Stages 1 through 4 with Builds as borrowed judge and dynamic `@{head}` / `#{pr}` waits), a disconnected delivery action doer (`merge` via injected merge gate and `delivery-install-request` via tracked installation coordinator without auto-approval), and a fail-closed 5-consecutive-distinct-matches parity ledger. Remove shipped idea #37 from `docs/graph-engine-ideas.md`.

## Maintenance review

- Scope: new isolated server modules under `packages/server/src/server/runs/delivery/{graphs.ts,parity.ts,actions.ts,delivery.test.ts}` plus documentation updates in `docs/graph-engine.md` and `docs/graph-engine-ideas.md`. Protected boundaries (`merge-gate.ts`, `bootstrap.ts`, and `runs/daemon/open.ts`) remain completely untouched; delivery actions stay disconnected from daemon startup.
- Compatibility & rollback: zero protocol, wire, or runtime behavior changes on live daemons; Stages 1 and 2 require zero built-in actions.
- Evidence: save-check validation across Stages 1–4, `createRunService` end-to-end execution for Stage 2 (including check-failure repair loop and dynamic waits), `createRunDriver` + `createDeliveryActions` end-to-end execution for Stage 4 (including `out of date` merge loop-back, tracked install wait, and owner rejection end), fail-closed 5-match parity ledger corruption/symlink checks, `oxfmt`, `oxlint`, full workspace `typecheck`, and Gitleaks.
