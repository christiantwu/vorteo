### Maintenance

- Close five Round-4 independent review findings in the disconnected live Factory graph-runner bridge (`R1a`/`R1b`, `R2b`, `R4b`, `R5b`, `R6b`): preserve unresolved send-back evidence across repeat boundaries while skipping driver-generated trouble outcomes on recovery, serialize recovery registration with issue starts so stale reads cannot displace active mappings, clear stale Factory pause ownership and replay withheld recovery after `already` plus owner re-pause, verify `runtimeGo` matches pending reservations at settlement and cleanup without deleting unrelated replacements, and route recovered pre-link stops (`link: null`) on persisted repair tickets to `stopRepairBrief`.

## Maintenance review

- Scope: internal live Factory graph-runner bridge (`packages/server/src/server/factory/lean/graph-live/`) and `docs/graph-engine.md`. Zero protocol or wire changes.
- Boundaries verified: `packages/server/src/server/factory/lean/merge-gate.ts`, `packages/server/src/server/bootstrap.ts`, and `packages/server/src/server/runs/daemon/open.ts` remain untouched; ordinary daemon runs continue refusing all six `FACTORY_ACTIONS` and `ONE_ISSUE_GRAPH`.
- Evidence: six red-then-green regressions (`R1a`, `R1b`, `R2b`, `R4b`, `R5b`, `R6b`) failed on `e4e5efad66` and pass on this commit alongside focused server/protocol/app tests, `format:check`, `lint`, and workspace typechecks.
