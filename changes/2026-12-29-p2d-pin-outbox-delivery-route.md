### Fixes

- Pinned each offline outbox composer entry's delivery route (`direct` vs `queue`) before sending so retries after a lost live or flush response never cross from direct send (`messageReceipts`) to the shared message queue and start a duplicate turn. Older persisted entries without the route flag default to `direct`.

## Maintenance review

Scope: `packages/app/src/offline-outbox/store.ts`, `packages/app/src/offline-outbox/flush.ts`, `packages/app/src/offline-outbox/outbox.test.ts`, `packages/app/src/composer/submit.ts`, and `packages/app/src/composer/index.tsx`. Verified with `outbox.test.ts`, `composer/submit.test.ts`, `oxfmt`, `oxlint`, and full monorepo `typecheck`. README unchanged.
