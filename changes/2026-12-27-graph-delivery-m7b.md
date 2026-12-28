### Features

- Add Milestone 7 Slice 7B disconnected delivery action adapters (`packages/server/src/server/runs/delivery/adapters.ts`): `createLeanDeliveryMergeAdapter` bridges `DeliveryActionPorts["mergeThroughGate"]` strictly through Lean's untouched `RecoverableMergeGate` pinned to exact PR number and 40-char head commit, and `createInstallationUpgradeAdapter` bridges `submitInstallRequest` and `inspectInstallRequest` to the scoped Host installation coordinator (`POST /api/installation/source-upgrades`, `GET /api/installation/source-upgrades/:id`, `GET /api/installation/update-status`) with atomic `temp + link(2)` per-ticket receipt fencing and zero owner-approval calls.

## Maintenance review

- Scope: adds `packages/server/src/server/runs/delivery/adapters.ts`, `adapters.test.ts`, and updates `docs/graph-engine.md`. Remains completely disconnected from `openGraphRuns` and `bootstrap.ts`; `factory/lean/merge-gate.ts`, `factory/lean/delivery/executor.ts`, `bootstrap.ts`, and `runs/daemon/open.ts` are untouched.
- Compatibility & rollback: additive isolated server module with zero wire, protocol, or live daemon runtime changes.
- Evidence: unit and concurrency tests in `adapters.test.ts` covering Lean merge-gate delegation, moved-head `out-of-date`, `recoverMerged`, mismatched PR/head refusal, HTTPS/loopback client validation, redirect refusal, atomic `temp + link(2)` submission fencing across crashes and concurrent submitters, symlinked receipt directory rejection, and coordinator status/step/follow verification, plus `oxfmt`, `oxlint`, full workspace `typecheck`, and Gitleaks.
