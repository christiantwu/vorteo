### Fixed

- Provider reset `prepare` and `confirm` now invalidate the reset read cache on entry and in `finally` without caching post-mutation views, so a read immediately after `confirm` queries the provider live and surfaces provider errors right away instead of returning a cached or synthetic fallback view.
- Supervisor `host.log` rotation now uses bigint file identity checks, falls back to verified path truncation when Windows `O_APPEND` file descriptors reject `ftruncateSync`, and disables further rotation for the process with a single logged warning if truncation fails.

## Maintenance review

Scope: `packages/server/src/services/quota-fetcher/reset-service.ts`, `packages/server/src/services/quota-fetcher/reset-service.test.ts`, `packages/server/scripts/supervisor.ts`, and `packages/server/scripts/supervisor.logging.test.ts`. Fixes the two CI failures from full run `52631227171` on PR #1263 (`provider-catalog-session.test.ts` on Linux and `supervisor.logging.test.ts` on Windows) plus Builds' requested circuit breaker so a failed truncate never repeatedly copies up to 50 MB on subsequent checks. Verified locally with `provider-catalog-session.test.ts`, `reset-service.test.ts`, `supervisor.logging.test.ts`, `oxfmt`, `oxlint`, and full workspace `typecheck`. Windows truncation behavior is verified by code inspection and unit coverage of the fallback/failure path; Windows CI will confirm it on the PR. README unchanged.
