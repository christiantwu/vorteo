### Fixes

- Verify Host delivery artifact-directory custody on adopted paired Host and Dev installations whose private coordinator configuration pins the Dev container and local Docker socket, including volume backing-store inspection, live container archive stat and birthtime binding checks across running and paused containers, physical isolation across all protected resources, and double-observation TOCTOU checks.
- Discover the fixed macOS ChatGPT Codex binary path independently in `findDefaultCodexBinary` and accept exact verified Codex build `0.169.0-alpha.11.1` alongside `0.162.1` for confined Lean Factory sessions.

## Maintenance review

Verified live adopted Host and Dev mount isolation, named volume driver and options inspection, live container archive stat and birthtime checks across all active bind mounts, fail-closed paused-container checks, lexical and physical path non-overlap across all protected files and directories, double-observation rechecks, and `verifyFactoryCodexConfig` checks on `0.169.0-alpha.11.1` for both boundaries.
