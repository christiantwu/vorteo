### Fixes

- Lean Factory can verify submitted Git changes on Windows using an isolated, empty global Git configuration.

## Maintenance review

The Windows evidence check creates a temporary configuration for each Git command and removes it after success or failure. The regression test checks both configuration isolation and cleanup.
