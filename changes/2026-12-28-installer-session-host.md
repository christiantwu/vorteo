### Features

- Enable the coordinator-managed macOS durable session host job on installer-layout Hosts (`deployment.hostReleaseLink`), matching legacy Host source-update installations.

### Fixes

- Enforce session host release-selection guards across installer Host upgrades (`host-release` and `upgrade`), source-upgrade rollbacks, and Lab self-updates so Host releases without `session-host-entrypoint.js` cannot be selected while the session host job is installed.
- Protect the release directory currently running inside the session host during Lab release pruning, failing closed when the live session host release cannot be verified.

## Maintenance review

Enabled `createSessionHostExecutor` in `packages/server/src/server/execution-installation/main.ts` through `sessionHostExecutorEnabled` whenever macOS has `sourceUpdates.currentReleaseLink` or `deployment.hostReleaseLink` with `host.startupValidation`. Added session host release-selection guards to `release-upgrade-runtime.ts` (`rollbackBlocker`), `lab-self-update-runtime.ts` (`releaseChangeBlocker` and `pointHostLink`), `scripts/installer/apply.mjs` (`hostRelease`), and `scripts/installer/upgrade.mjs` (`hostStep`), and updated Lab release pruning (`pruneLabReleases`) to keep any live session host release and skip pruning on verification errors. Updated `docs/execution-installation.md` and conversion summary copy. Verified with focused server and installer tests, build, typecheck, and lint; live installation and session host activation on M2 await Builds merge and source upgrade. README overview and onboarding are unchanged.
