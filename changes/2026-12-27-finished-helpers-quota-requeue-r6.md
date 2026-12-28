### Fixes

- Record a bounded per-starter causal outcome log (`stopOutcomeLogs`, capped at 64 entries) and stamp `retiredAtSeq` when ordinary/productive failed turns retire from `openStopNoticeTokens`, so a delayed acceptance acknowledgment for a retired token still observes the exact first intervening cancellation, unproductive quota rejection, or normal completion with zero unbounded memory retention.

## Maintenance review

- Scope: `packages/server/src/server/agent/agent-manager.ts` and targeted delayed-settlement regressions in `packages/server/src/server/agent/agent-manager.test.ts`.
- Evidence: regressions covering retired Turn-A token followed by intervening Turn-B unproductive quota rejection (+ Turn C completion), Turn-B cancellation (+ Turn C completion), and Turn-B normal completion (+ Turn C cancellation), plus bounded retention across repeated failures.
