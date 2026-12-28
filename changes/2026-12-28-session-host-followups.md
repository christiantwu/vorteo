### Maintenance

- Document that full maintenance delegation approves Host-agent session host operations (`request-session-host --install`, `--remove`, `--restart`) after the 30-second cancellation window, matching `delegated-admission.ts`.
- Remove the `session-host/release.json` retention receipt after verified session host removal so release pruning does not fail closed on a leftover receipt without a lock.
- Add direct tests covering installer `upgrade` `hostStep`, source-upgrade `rollbackBlocker`, Lab `releaseChangeBlocker` and `pointHostLink` session host release guards, and non-stubbed `pruneLabReleases` receipt retention.

## Maintenance review

Addressed the three non-blocking review follow-ups from PR #1250: updated `docs/execution-installation.md` ("Session host job") to document full maintenance delegation accurately without altering `OWNER_ONLY_OPERATIONS`; updated `removeSessionHost` in `packages/server/src/server/execution-installation/session-host-job.ts` to delete `session-host/release.json` after verified bootout, lock exit, and launchd unlisting; and added direct tests across `session-host-job.test.ts`, `lab-self-update.test.ts`, `release-upgrade-runtime.test.ts`, and `scripts/installer/upgrade.test.mjs`. Verified with focused server/installer suites, build, typecheck, lint, and format. README overview and onboarding are unchanged.
