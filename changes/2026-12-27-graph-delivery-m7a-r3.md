### Fixes

- Close the three remaining Milestone 7 Slice 7A Round-2 blockers (`feat/graph-delivery-m7a` Round 3): bind Stage 2–4 wait verification in `extractRunDeliveryEvidence` to the effective `head`/`pr` values actually seen by each wait step so an extra overwritten `pr` before `Wait for PR merged` fails parity, require authoritative Stage 3 `Install and verify` completion (`outcome === "installed"`) independently of nullable receipt fields, canonicalize equivalent ledger home paths (`resolve`/`realpath`) before selecting the serialization lock key, and correct the Round-1 change fragment's test-scope description.

## Maintenance review

- Scope: Round-3 fixes in `packages/server/src/server/runs/delivery/{parity.ts,delivery.test.ts}`, `changes/2026-12-27-graph-delivery-m7a.md`, and this fragment. Protected files (`merge-gate.ts`, `bootstrap.ts`, and `runs/daemon/open.ts`) remain completely untouched.
- Compatibility & rollback: zero protocol, wire, or live daemon runtime changes.
- Evidence: new regressions covering Stage 2 overwritten-`pr` merge-wait rejection, Stage 3 failed `Install and verify` carry-on rejection with nullable receipt fields, and concurrent mismatch + match appends across relative vs absolute paths resolving to the same ledger, plus `oxfmt`, `oxlint`, full workspace `typecheck`, and Gitleaks.
