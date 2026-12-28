### Fixes

- Reserve delivery parity ledger append ordering synchronously before asynchronous path canonicalization (`withCanonicalLedgerTurn` in `packages/server/src/server/runs/delivery/parity.ts`) so a faster concurrent path lookup through an equivalent path alias cannot overtake an earlier caller and produce a false qualification streak.

## Maintenance review

- Scope: Round-4 FIFO-reservation fix in `packages/server/src/server/runs/delivery/{parity.ts,delivery.test.ts}` and this fragment. Protected files (`merge-gate.ts`, `bootstrap.ts`, and `runs/daemon/open.ts`) remain completely untouched.
- Compatibility & rollback: zero protocol, wire, or live daemon runtime changes; reservations and locks always clean up in `finally`.
- Evidence: deterministic delayed-lookup regression in `delivery.test.ts` delaying the relative-path mismatch lookup while the absolute-path match arrives, verifying mismatch precedes match on disk, returned entries match disk, and qualification stays false with a streak of 1, plus `oxfmt`, `oxlint`, full workspace `typecheck`, and Gitleaks.
