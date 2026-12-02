### Fixes

- Verify Host delivery artifact-directory custody on adopted paired Host and Dev installations whose private coordinator configuration pins the Dev container and local Docker socket.
- Resolve a single configured native Codex binary from Host provider overrides and accept verified Codex build `0.169.0-alpha.11.1` for confined Lean Factory sessions.

## Maintenance review

Verified live adopted Host and Dev mount isolation, lexical and physical path non-overlap, privileged and socket-mount rejection, configured Codex binary lookup, and `verifyFactoryCodexConfig` checks on `0.169.0-alpha.11.1` for both boundaries.
