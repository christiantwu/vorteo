### Changed

- Place answered open questions at the front of the pending message queue (after any in-flight/unresolved delivery, explicit `send_now` item, or earlier queued question answers, and ahead of ordinary queued follow-ups) so answers that cannot steer into an active turn run first as soon as the turn ends.

## Maintenance review

- Scope: `packages/server/src/server/message-queue/store.ts`, `packages/server/src/server/message-queue/service.ts`, `packages/server/src/server/message-queue/store.test.ts`, and `packages/server/src/server/message-queue/service.test.ts`.
- Protocol/wire compatibility: No protocol or persisted-record schema changes; `insertAtFront` is a server-internal option on `MessageQueueStore.mutate`, and existing `QueueOperation` receipts remain unchanged.
- Verification: `packages/server` message-queue store, service, delivery, and agent-question tests plus full pre-commit hooks and secret scan.
