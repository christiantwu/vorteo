### Fixes

- Catch and sanitize exceptions thrown by custom `verifyServedInterface` callbacks in `packages/server/src/server/runs/delivery/adapters.ts`, returning a sanitized `{ kind: "failed" }` result with no credential-bearing exception cause so persisted action trouble reports cannot expose bearer tokens.

## Maintenance review

- Scope: Round-4 fix in `packages/server/src/server/runs/delivery/{adapters.ts,adapters.test.ts}` and this fragment. Protected files remain completely untouched and the adapters remain disconnected from daemon startup.
- Compatibility & rollback: zero protocol, wire, or live daemon runtime changes.
- Evidence: end-to-end `createDeliveryActions` regression with a throwing `verifyServedInterface` asserting zero synthetic credentials in `report.trouble`, plus `oxfmt`, `oxlint`, full workspace `typecheck`, and Gitleaks.
