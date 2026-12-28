### Fixes

- Close all 4 Round-2 review concurrency findings for finished-helpers quota-requeue stop tracking: bind queued acceptance synchronously to a per-turn `StopNoticeToken` at `turn_started` before asynchronous settlement, settle open tokens on turn completion or cancellation so later turn cancellations cannot erase an earlier completed turn's pending writes behind a delayed sweep, attribute live `tool_call` events strictly to the active `turnId` and reset `activeTurnHadToolCall` on turn termination, and skip registering followed-message listeners after `MessageQueueService.close()` while preserving durable queue persistence.

## Maintenance review

- Scope: `agent/agent-manager.ts`, `agent/finish-subscriptions/index.ts`, `agent/agent-messages/delivery.ts`, `message-queue/delivery.ts`, `message-queue/agent-delivery.ts`, `message-queue/service.ts`, `websocket-server.ts`, and `bootstrap.ts` (`captureStopNoticeToken` wiring only; all `FACTORY_ACTIONS` and `ONE_ISSUE_GRAPH` refusals remain untouched), plus targeted regressions in `agent-manager.test.ts` and `message-queue/service.test.ts`.
- Evidence: regressions for delayed queued settlement across immediate rejection with refused requeue and immediate normal completion, delayed clearing sweep across retry + normal completion + later turn cancellation, stale-turnId `tool_call` attribution and terminal flag reset, and post-close durable queueing with zero leaked listeners.
