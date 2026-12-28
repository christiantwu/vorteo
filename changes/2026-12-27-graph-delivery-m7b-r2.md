### Fixes

- Harden Milestone 7 Slice 7B installation upgrade adapter (`packages/server/src/server/runs/delivery/adapters.ts`):
  - Require positive Host/coordinator release alignment (`coordinatorFollow.available === false` and non-empty matching `coordinatorRelease === runningRelease === hostRelease`) from `update-status` even when a custom `verifyServedInterface` hook is provided.
  - Require exactly one succeeded `host` step and exactly one succeeded `coordinator` step, rejecting missing, duplicate, or contradictory required steps.
  - Validate bearer token header syntax at construction and sanitize coordinator HTTP error payloads and fetch exceptions (extended in Round 3 to cover `record.detail`, alignment diagnostics, malformed JSON/body-read errors, and sanitized POST error causes).
  - Require an explicit `trustedRoot`, validate platform-native path components (`path.sep`) beneath it, and call `syncDirectory` on newly created ancestors and on `receiptDir` immediately after atomic `link(2)` before issuing `POST /api/installation/source-upgrades`.
  - Use `z.string().uuid()` matching the coordinator route validator for both inspection and submitted receipts.

## Maintenance review

- Scope: Round-2 hardening in `packages/server/src/server/runs/delivery/{adapters.ts,adapters.test.ts}` and this fragment. Protected files (`merge-gate.ts`, `executor.ts`, `bootstrap.ts`, `runs/daemon/open.ts`) remain completely untouched and the adapters remain disconnected from daemon startup.
- Compatibility & rollback: zero protocol, wire, or live daemon runtime changes.
- Evidence: Round-2 regressions in `adapters.test.ts` covering mismatched/missing `coordinatorFollow.current` alignment (including with custom `verifyServedInterface`), missing and duplicate/contradictory coordinator steps, bearer token header rejection and error-echo/exception redaction, pre-POST directory fsync ordering, POSIX literal-backslash ancestor-symlink handling under `trustedRoot`, and strict RFC-4122 UUID refusal before HTTP GET, plus `oxfmt`, `oxlint`, full workspace `typecheck`, and Gitleaks.
