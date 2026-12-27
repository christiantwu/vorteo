### Maintenance

- Reject explicitly supplied blank `planRevision` / `expectedPlanRevision` pins and require a non-empty committed reservation revision in `goReservationProblem`, `requireVerifiedBuild`, and `buildMergeEvidenceFromLedger` so empty revision pins can never bypass live plan verification.

## Maintenance review

- Scope: `packages/server/src/server/factory/lean/graph-live/evidence-bridge.ts` and `live-runner.test.ts`. Zero protocol or wire changes.
- Boundaries verified: `packages/server/src/server/factory/lean/merge-gate.ts`, `packages/server/src/server/bootstrap.ts`, and `packages/server/src/server/runs/daemon/open.ts` remain untouched.
- Evidence: blank-pin `R5d` regression failed RED on `7cbe69b68e` and passes GREEN alongside all 27 `live-runner.test.ts` cases, `oxfmt`, `oxlint`, full 13-workspace typecheck, and Gitleaks secret scan.
