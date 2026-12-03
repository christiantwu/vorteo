### Fixes

- Defer reattachment of local Lean Factory `lead` Builders during `runtime.recover()` when their lease was released by `pause-all`, keeping `builderIngress` closed until normal re-claim re-acquires the lease and `verifyPausedLeadContinuity` proves continuity of the original claim attempt, runner, branch head, private plan, and go approval before reattaching and consuming the saved reply once.
- Isolate per-issue `runtime.recover()` failures in `createLeanBootstrap` so one issue that cannot recover detaches cleanly and logs a warning without stalling recovery and reconciliation of other issues.

## Maintenance review

Verified already-paused/released state recovery, normal `recoverPausedLean` pause/resume, interrupted and repeated pause/resume cycles, foreign-lease ownership changes, changed branch head, brand-new claim attempt refusal, single consumption of the saved `FACTORY BUILDER READY` reply, and multi-issue recovery isolation in `packages/server/src/server/factory/lean/pause-resume-continuity.test.ts` and `packages/server/src/server/factory/lean/shadow-observations.test.ts`.
