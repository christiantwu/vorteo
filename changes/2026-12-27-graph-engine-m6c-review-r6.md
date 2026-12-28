### Maintenance

- Close the final two Round-6 `R5` reservation edge cases in the disconnected live Factory graph-runner bridge (`R5d`): never allow `Clear to build` to clear an orphaned `runtimeGo` without rechecking preconditions and atomically establishing a committed reservation, and require explicit `planRevision` / `expectedPlanRevision` pins in Build and Merge evidence checks to match the committed reservation.

## Maintenance review

- Scope: internal live Factory graph-runner bridge (`packages/server/src/server/factory/lean/graph-live/clear-to-build-go.ts`, `evidence-bridge.ts`, `live-runner.test.ts`). Zero protocol or wire changes.
- Boundaries verified: `packages/server/src/server/factory/lean/merge-gate.ts`, `packages/server/src/server/bootstrap.ts`, and `packages/server/src/server/runs/daemon/open.ts` remain untouched; ordinary daemon runs continue refusing all six `FACTORY_ACTIONS` and `ONE_ISSUE_GRAPH`.
- Evidence: `R5d` failed RED on `4935e56461` and passes GREEN on this commit alongside all 27 `live-runner.test.ts` tests, `oxfmt`, `oxlint`, full 13-workspace typecheck, and Gitleaks secret scan.
