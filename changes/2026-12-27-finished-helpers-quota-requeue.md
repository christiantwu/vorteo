### Fixes

- Guard finished-helpers stop tracking against unproductive account usage-limit rejections and queue requeues so `stopSeenByParentAt` clears when a starter's attempt never reaches model work and re-arms when a requeued finish notice is later delivered into a productive turn.

## Maintenance review

- Scope: internal server message-queue delivery, `AgentManager` stop-fact tracking, `keptAtFloor` retry wiring, and `docs/protocol-compatibility.md`. Zero protocol or wire changes.
- Safety verified: clearing `stopSeenByParentAt` on unproductive `quota_exhausted` failures and `onMessageQuotaRequeued` leaves already-handled stops untouched, prevents unrelated later turns from falsely setting `stopHandledByParentAt`, and cleans up followed-message listeners on completion, deletion, or service close.
- Evidence: red-then-green regressions in `packages/server/src/server/agent/agent-manager.test.ts` and `packages/server/src/server/message-queue/service.test.ts`, plus focused suites (`message-queue/{service,delivery,store}.test.ts`, `finished-helpers/service.test.ts`: 90/90 passed), `format:check`, `lint`, and workspace typechecks.
