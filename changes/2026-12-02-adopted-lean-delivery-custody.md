### Fixes

- Verify Host delivery artifact-directory custody on adopted paired Host and Dev installations against a private `0600` `adopted-mount-topology.json` snapshot pinning `engineId`, `engineSocketIdentity`, `startedAt`, and active bind `dev:ino` identities, alongside named-volume backing-store inspection, live container archive stat and birthtime checks, fail-closed active-state enforcement, physical isolation across all protected resources, and double-observation TOCTOU checks.
- Discover the fixed macOS ChatGPT Codex binary path independently in `findDefaultCodexBinary` and accept exact verified Codex build `0.169.0-alpha.11.1` alongside `0.162.1` for confined Lean Factory sessions.

## Maintenance review

Verified `publishAdoptedMountTopology` and `verifyAdoptedContainerArtifactCustody` across missing snapshot refusal, replaced-inode refusal, archive-stat mismatch refusal, post-start birthtime refusal, bind-backed volume refusal, paused-container refusal, double-observation TOCTOU checks, and `verifyFactoryCodexConfig` on `0.169.0-alpha.11.1` for both boundaries.
