### Fixed

- Marked `RunningCommandTicker` decorative (`aria-hidden`) so screen readers do not read live thinking text twice alongside the timeline, and scoped the `inline-thinking` browser test locator to plugin timeline rows (`[data-plugin-row="true"]`).
- Buffered terminal keystrokes and pastes in FIFO order while the daemon WebSocket is disconnected or reconnecting (`!isConnected || client.isConnected === false`) and flushed them automatically on reconnect so keystrokes typed right after a disconnect are never silently dropped.

## Maintenance review

Fixes both full-suite browser test regressions (`plugin-timeline.spec.ts:52` and `terminal-protocol-query.spec.ts:314`); no protocol, state, or migration changes required.
