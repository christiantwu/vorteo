### Fixes

- Close Round-1 review edge cases for finished-helpers quota-requeue stop tracking: bind finish notices to their dispatch epoch so late start acknowledgments cannot restore rejected stops, serialize per-starter stop-fact writes and clearing sweeps so retry acceptance cannot race a delayed sweep, retain followed-message listeners across uncertain delivery attempts, verify original notice text before firing retry acceptance on edited requeued items, and align `AgentManager`'s unproductive quota check with `QueueDeliveryWorker`'s `!hadToolCall` guard.

## Maintenance review

- Scope: `agent-manager.ts`, `finish-subscriptions/index.ts`, `bootstrap.ts` (`captureStopNoticeEpoch` wiring only; all `FACTORY_ACTIONS` and `ONE_ISSUE_GRAPH` refusals remain untouched), and `message-queue/service.ts`, plus targeted regressions in `agent-manager.test.ts` and `message-queue/service.test.ts`.
- Evidence: targeted regressions for late acknowledgment epoch mismatch, delayed-sweep retry serialization, productive `tool_call` quota failure, uncertain attempt history repair/discard/requeue retry, and edited requeued notice suppression, plus focused suites, `format:check`, `lint`, and workspace typechecks.
