### Fixes

- Bind each accepted turn's `StopNoticeToken` in `AgentManager.streamAgent` before releasing staged provider events so terminal events emitted before `startTurn()` resolves settle the exact token handed to queued delivery on `turn_started`.
- Pass `submission.turnId` on `MessageQueueStore.onQuotaRequeued` and scope `AgentManager.noteQuotaRequeuedTurn` idempotently to the originating `turnId` so a delayed quota requeue from an earlier rejected turn cannot cancel a newer turn's token or erase its seen mark.

## Maintenance review

- Scope: `packages/server/src/server/agent/agent-manager.ts`, `packages/server/src/server/message-queue/store.ts`, `packages/server/src/server/message-queue/service.ts`, `packages/server/src/server/message-queue/delivery.ts`, `packages/server/src/server/message-queue/agent-delivery.ts`, and targeted regressions in `packages/server/src/server/agent/agent-manager.test.ts`.
- Evidence: real staged-event regressions across unproductive quota rejection, normal completion, and cancellation emitted before `startTurn()` resolves, plus a delayed Turn-A quota requeue regression arriving after Turn B has started and recorded a finish notice.
