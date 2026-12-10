### Added

- Support cancelling active `lab-update`, `source-upgrade`, and `release-upgrade` jobs through `InstallationManagement` (`management-status` / `management-cancel`) under existing full maintenance delegation with durable receipts, exact revision and digest matching, and cancellation-only authority.

### Fixed

- Prevent Lab self-update build steps (`runLogged`) from wedging indefinitely when a build process exits while an orphan descendant keeps `stdout` open or ignores `SIGTERM` on cancellation/timeout, by draining briefly after exit, signalling the full process group, and escalating to `SIGKILL`.

## Maintenance review

- Scope: `packages/server/src/server/execution-installation/management.ts`, `packages/server/src/server/execution-installation/lab-self-update.ts`, `packages/server/src/server/execution-installation/lab-self-update-runtime.ts`, `packages/server/src/server/execution-installation/server.ts`, and `packages/server/src/server/execution-installation/lab-self-update.test.ts`.
- Security/boundaries: Reuses the existing cancellation-only `InstallationManagement` surface (Host-agent only, full maintenance delegation required, exclusive intent/result receipts, exact `authorityRevision` + `revision` + `jobSha256` match); never approves, grants authority, or bypasses owner boundaries.
- Verification: `lab-self-update.test.ts`, `server.e2e.test.ts` management cancellation suite, `release-upgrades.test.ts`, all 5 pre-commit hooks, and `security:secrets`.
