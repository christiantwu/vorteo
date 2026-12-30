### Improved

- Added a persisted offline outbox (`@vorteo:offline-outbox:v1`) so plain-text Open Question answers and composer messages submitted while offline or during brief connection drops stay queued optimistically and replay automatically on reconnect (with question-fingerprint checks and idempotent message IDs).
- Added low-priority idle background prefetching of up to 5 pinned and recently active thread timelines (20 items each) after reconnect hydration finishes, skipping automatically on Data Saver, hidden tabs, or offline hosts so tapping active threads works instantly offline.

## Maintenance review

Scope: `packages/app/src/offline-outbox/store.ts`, `packages/app/src/offline-outbox/flush.ts`, `packages/app/src/offline-outbox/outbox.test.ts`, `packages/app/src/runtime/idle-prefetch.ts`, `packages/app/src/runtime/idle-prefetch.test.ts`, `packages/app/src/open-questions/give-answer.ts`, `packages/app/src/open-questions/send-answer.ts`, `packages/app/src/open-questions/card.tsx`, `packages/app/src/composer/submit.ts`, `packages/app/src/composer/index.tsx`, and `packages/app/src/runtime/host-runtime.ts`. Verified with `outbox.test.ts`, `idle-prefetch.test.ts`, `open-questions/drafts.test.ts`, `composer/submit.test.ts`, `host-runtime.test.ts`, `oxfmt`, `oxlint`, and full workspace `typecheck`. README unchanged.
