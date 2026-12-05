### Fixes

- Retry delivering restart-drain warnings when a running provider initially reports steering unavailable (such as Antigravity mid-wire-prompt), so long turns receive the pause warning as soon as they enter a steerable boundary.
- Clear composer draft text synchronously on submit and read the live editor buffer on send failure so a fast rejection during a brief Host pause never duplicates the prompt.
- Read fresh turn liveness on queue Send now and allow unpaused queues to deliver Send now across rapid turn transitions instead of failing with an active-turn mismatch error.

## Maintenance review

Added pending restart-steer retry (retrying only explicit unavailable responses, preserving one stable delivery ID per drain/agent/turn, and identity-checking pending entry removal on cancellation/replacement) in `AgentManager`, synchronous empty-text flush in `useAgentInputDraft` plus live editor snapshot fallback in `Composer`, fresh `activeTurnId` lookup in `useMessageQueue`, and unpaused `send_now` turn-transition handling in `QueueDeliveryWorker`/`AgentManager`, with focused tests for all paths.
