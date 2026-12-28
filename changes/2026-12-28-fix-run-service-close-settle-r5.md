### Fixes

- Fence `createHostWorkClaims` late-refusal cleanup in `packages/server/src/server/runs/locks/host-claims.ts` against daemon shutdown (`isClosing: () => closed` wired from `RunService`), so a delayed issue-claim acquisition whose post-close `isLeanOn()` check fails or throws refuses cleanly without calling `base.release()` on a claim already adopted by a replacement service. Normal non-shutdown Lean conflict handling remains unchanged.

## Maintenance review

- Scope: Round-5 fix in `packages/server/src/server/runs/locks/host-claims.ts`, `packages/server/src/server/runs/{service.ts,service.test.ts}`, Round-4 fragment filename correction, and this fragment. Protected files remain completely untouched.
- Compatibility & rollback: zero protocol, wire, or schema changes.
- Evidence: two-service issue-claim handoff regression in `service.test.ts` with a throwing post-close `isLeanOn()` check proving replacement Service B retains its active issue claim with zero `claims.release` calls, plus `locks/locks.test.ts`, `engine/driver.test.ts`, `service.test.ts`, `delivery/delivery.test.ts`, `daemon/open.test.ts`, `oxfmt`, `oxlint`, full workspace `typecheck`, and Gitleaks.
