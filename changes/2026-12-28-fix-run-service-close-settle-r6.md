### Fixes

- Recheck `closing()` inside `createHostWorkClaims` (`packages/server/src/server/runs/locks/host-claims.ts`) after `checkIssueAllowed()` resolves and immediately before `base.take()` (removing any pending `inFlight` token on refusal), preventing a closed service paused in its initial Lean check from acquiring a new orphaned remote issue claim after shutdown.

## Maintenance review

- Scope: Round-6 fix in `packages/server/src/server/runs/locks/host-claims.ts`, `packages/server/src/server/runs/service.test.ts`, and this fragment. Protected files remain completely untouched.
- Compatibility & rollback: zero protocol, wire, or schema changes.
- Evidence: deterministic regression in `service.test.ts` (`1c`) proving zero remote `base.take()` calls when Service A closes mid-`isLeanOn()` and confirming replacement Service B acquires the same issue under a new `runKey`, plus `locks/locks.test.ts`, `engine/driver.test.ts`, `delivery/delivery.test.ts`, `daemon/open.test.ts`, `oxfmt`, `oxlint`, full workspace `typecheck`, and Gitleaks.
