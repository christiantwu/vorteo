### Fixes

- Close remaining Milestone 7 Slice 7B Round-2 review findings in `packages/server/src/server/runs/delivery/adapters.ts`:
  - Sanitize all coordinator-derived report text (`record.detail` across failed, rejected, cancelled, pending, and succeeded responses; release-alignment diagnostics; served interface fields) and response JSON/body-read exceptions (`readJsonBody`), and drop raw credential-bearing exception `cause` chains on POST transport failures so synthetic credentials can never reach persisted action reports.
  - Unconditionally `fsync` every ancestor directory beneath `trustedRoot` on every claim path (including existing-directory and `EEXIST` paths) before linking the receipt and issuing `POST /api/installation/source-upgrades`, preventing concurrent creators or retries after a failed parent sync from posting without durable ancestor entries.

## Maintenance review

- Scope: Round-3 hardening in `packages/server/src/server/runs/delivery/{adapters.ts,adapters.test.ts}`, Round-2 fragment wording update, and this fragment. Protected files (`merge-gate.ts`, `executor.ts`, `bootstrap.ts`, `runs/daemon/open.ts`) remain completely untouched and the adapters remain disconnected from daemon startup.
- Compatibility & rollback: zero protocol, wire, or live daemon runtime changes.
- Evidence: Round-3 regressions in `adapters.test.ts` running `createDeliveryActions` end-to-end with synthetic bearer credentials across `record.detail` (failed/rejected/cancelled/succeeded), alignment diagnostics, malformed JSON, response-body read exceptions, and POST transport errors (including `error.cause`), plus deterministic delayed-parent-sync concurrency and failed-parent-sync retry durability regressions, `oxfmt`, `oxlint`, full workspace `typecheck`, and Gitleaks.
