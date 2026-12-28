### Fixes

- Close remaining Milestone 8 Slice 8B Round-2 review findings in `packages/server/src/server/runs/releases/adapters.ts`:
  - Enforce exclusive per-checkout ownership (`withCheckoutTurn`) across deploy/verify, tag verification/creation/push, and records commits, and invalidate/update per-checkout prepared-commit state across every `checkout.prepare` call so neither `deploy A -> tag B -> tag A` nor overlapping requests (even with `verifiedCheckout`) can publish a tag against the wrong commit.
  - Reject leading-hyphen tag names (such as `-beta` or `--force`) before touching checkout.

## Maintenance review

- Scope: Round-3 hardening in `packages/server/src/server/runs/releases/{adapters.ts,adapters.test.ts}` and this fragment. Protected files (`factory/lean/delivery/executor.ts`, `factory/lean/merge-gate.ts`, `bootstrap.ts`, `runs/daemon/open.ts`) remain completely untouched and the adapters remain disconnected from daemon startup.
- Compatibility & rollback: zero protocol, wire, or live daemon runtime changes.
- Evidence: Round-3 regressions in `adapters.test.ts` covering `deploy A -> tag B -> tag A` prepared-state invalidation, overlapping concurrent `publishTag` requests with live `verifiedCheckout` verification, and leading-hyphen tag refusal (`-beta`, `--force`) with zero checkout calls, plus `oxfmt`, `oxlint`, full workspace `typecheck`, and Gitleaks.
