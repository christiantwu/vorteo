### Maintenance

- Close the final four Round-5 independent review findings in the disconnected live Factory graph-runner bridge (`R1c`, `R1d`, `R2c`, `R5c`): serialize recovery evidence reconciliation inside `inFinishTurn` with an authoritative snapshot re-read, persist Accept send-back `improvements` into the authoritative finish values so restart recovery restores the exact list, distinguish positively ended runs from unknown status during recovery so transient read errors never displace an active mapping, and enforce a single committed-reservation + full plan-identity check (`samePlanIdentity`) fail-closed through Build and Merge (with an explicit `allowUnreservedStandalone` opt-in for standalone evidence fixtures).

## Maintenance review

- Scope: internal live Factory graph-runner bridge (`packages/server/src/server/factory/lean/graph-live/`). Zero protocol or wire changes.
- Boundaries verified: `packages/server/src/server/factory/lean/merge-gate.ts`, `packages/server/src/server/bootstrap.ts`, and `packages/server/src/server/runs/daemon/open.ts` remain untouched; ordinary daemon runs continue refusing all six `FACTORY_ACTIONS` and `ONE_ISSUE_GRAPH`.
- Evidence: four red-then-green regressions (`R1c`, `R1d`, `R2c`, `R5c`) failed on `8c49601c39` and pass on this commit alongside all 26 `live-runner.test.ts` cases, focused server/protocol/app tests, `oxfmt`, `oxlint`, and full workspace typechecks.
