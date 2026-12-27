### Maintenance

- Close six edge-case race and recovery gaps in the disconnected live Factory graph-runner bridge (`R1`–`R6`): full repository-relative evidence pre-validation and all-step fail-closed evidence gating, preserving active issue mappings on ended `already` retries, atomic conditional resume inside the graph driver's mutation turn, Factory-scoped recovery with withheld-run replay across owner pauses, token-bound re-verification on `Clear to build` settlement, and immediate pre-start Build cancellation propagation.

## Maintenance review

- Scope: internal live Factory graph-runner bridge (`packages/server/src/server/factory/lean/graph-live/`) and internal `RunDriver`/`RunService` helpers (`ResumeCondition`, `recoverRuns`, `advanceRun`). Zero protocol or wire changes.
- Boundaries verified: `packages/server/src/server/factory/lean/merge-gate.ts`, `packages/server/src/server/bootstrap.ts`, and `packages/server/src/server/runs/daemon/open.ts` remain untouched; ordinary daemon runs continue refusing all six `FACTORY_ACTIONS` and `ONE_ISSUE_GRAPH`.
- Evidence: six targeted red-then-green regressions (`R1`–`R6`) failed on `7267a84f11` and pass with these fixes alongside focused server and app test suites, typechecks, and lint.
