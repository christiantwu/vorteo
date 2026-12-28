### Fixes

- Add `RunDriver.close()` and call it inside `RunService.close()` (alongside gating `mayWork()` on `!closed` and stopping `advance()` after an `end`-only round) so shutdown stops further background rounds and drains in-flight store/graph reads without waiting on hung external ports. Eliminates the ~16% Stage 2 teardown race in `packages/server/src/server/runs/delivery/delivery.test.ts`.

## Maintenance review

- Scope: `packages/server/src/server/runs/engine/driver.ts`, `packages/server/src/server/runs/service.ts`, `packages/server/src/server/runs/service.test.ts`, and this fragment.
- Compatibility & rollback: zero protocol, wire, or schema changes; purely tightens daemon and test shutdown hygiene.
- Evidence: 25-iteration close-then-rm drain regression in `service.test.ts`, 30x stress loop of `delivery.test.ts` (0/30 failures), `driver.test.ts`, `open.test.ts`, `oxfmt`, `oxlint`, full workspace `typecheck`, and Gitleaks.
