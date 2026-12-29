### Fixed

- Re-invalidated the provider reset read cache after `prepare` and `confirm` settle so a concurrent read started after mutation entry cannot write stale pre-reset credits back into the cache.

## Maintenance review

Scope: `packages/server/src/services/quota-fetcher/reset-service.ts` and `packages/server/src/services/quota-fetcher/reset-service.test.ts`. Calls `invalidateReadCache(providerId)` a second time once `prepare` or `confirm` settles and writes the post-mutation view under that newer generation, closing the mid-mutation read window. Verified with `packages/server/src/services/quota-fetcher/reset-service.test.ts` (17/17 passing, including the new mid-confirm read regression test), `oxlint`, `oxfmt`, and `typecheck`. README unchanged.
