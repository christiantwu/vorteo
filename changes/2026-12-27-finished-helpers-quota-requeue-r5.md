### Fixes

- Preserve the distinction between current terminal cancellations (which clear all eligible unhandled seen notices, including one left over from an earlier productive failure) and delayed historical quota requeues (which remain scoped to their originating `turnId` so newer turns' notices stay intact).
- Retire failed-turn stop-notice tokens from `openStopNoticeTokens` on ordinary and productive failures (while keeping `outcome: "open"` for any in-flight acknowledgment and cleaning up evicted entries) so repeated failed turns cannot accumulate open tokens.

## Maintenance review

- Scope: `packages/server/src/server/agent/agent-manager.ts` and targeted regressions in `packages/server/src/server/agent/agent-manager.test.ts`.
- Evidence: regressions covering bound-token Turn A productive failure -> Turn B unproductive failure clearing seen (so Turn C cannot mark handled), and 80 repeated ordinary failed turns leaving 0 open tokens and <= 64 tracked turn tokens.
