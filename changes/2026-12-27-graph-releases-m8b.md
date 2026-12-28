### Features

- Add Milestone 8 Slice 8B disconnected release action adapters (`packages/server/src/server/runs/releases/adapters.ts`): implements `createReleaseMainGuardAdapter`, `createReleaseDeployVerifyAdapter`, `createReleaseTagPublisherAdapter`, `createReleaseRecordsAdapter`, and `createReleaseActionPorts` on top of Lean's existing `DeliveryCheckoutPort`, `BranchEvidencePort`, and `DeliveryStepAdapter` interfaces while leaving `factory/lean/delivery/executor.ts` untouched.

## Maintenance review

- Scope: adds `packages/server/src/server/runs/releases/adapters.ts`, `adapters.test.ts`, and updates `docs/graph-engine.md`. Remains completely disconnected from `openGraphRuns` and `bootstrap.ts`; `factory/lean/delivery/executor.ts`, `factory/lean/merge-gate.ts`, `bootstrap.ts`, and `runs/daemon/open.ts` are untouched.
- Compatibility & rollback: additive isolated server module with zero wire, protocol, or live daemon runtime changes.
- Evidence: unit tests in `adapters.test.ts` covering unmoved/moved/cancelled main checks, static recipe command validation (`VORTEO_RELEASE_*` env only), verify JSON report + `artifactEvidence` checks, timeout-to-`unknown` mapping, immutable tag name validation and atomic push `unknown`/conflict handling, append-only records commit `unknown`/no-op refusal, and `createReleaseActionPorts` composition, plus `oxfmt`, `oxlint`, full workspace `typecheck`, and Gitleaks.
