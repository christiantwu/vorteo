### Fixes

- Allow workspace pane remount browser tests three minutes so cold OpenCode bridge startup can finish within its existing two-minute budget.

## Maintenance review

Reviewed workspace pane remount test deadlines against the cold bridge startup allowance and the sibling workspace suite. Only the suite deadline changes; all assertions, waits and test steps remain unchanged. Production timeouts are unchanged.
