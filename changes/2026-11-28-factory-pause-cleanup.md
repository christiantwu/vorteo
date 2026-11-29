### Fixes

- Factory reports pending runner cleanup on paused projects and retains the drain when stopping fails.

## Maintenance review

The local Host operator can close a missing managed Codex runner through its original authenticated session Host. A missing acknowledgment leaves the launch open for recovery.
