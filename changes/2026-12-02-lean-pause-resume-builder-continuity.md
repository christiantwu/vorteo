### Fixes

- Defer reattachment of local Lean Factory `lead` Builders during `runtime.recover()` when their lease was released by `pause-all`, keeping `builderIngress` closed until normal re-claim re-acquires the lease and `verifyPausedLeadContinuity` (plus `verifyBuilderRestore` immediately before ingress registration) proves continuity of the original claim attempt, runner, branch head, private plan, and go approval before reattaching and consuming the saved reply once.
- Isolate per-issue `runtime.recover()` failures in `createLeanBootstrap` so one issue that cannot recover detaches cleanly and logs a warning without stalling recovery and reconciliation of other issues.

## Maintenance review

Verified already-paused/released state recovery, normal `recoverPausedLean` pause/resume, interrupted and repeated pause/resume cycles, foreign-lease ownership changes, changed branch head (both with a saved plan and under an active lease without a saved plan), brand-new claim attempt refusal (including under a live lease without a saved plan, when `open()` adopts a stale pending launch, and when adoption retries in the same runtime after a failed initial `recordOpen` write), TOCTOU fencing during deferred agent load, transient branch lookup failures in local and host-dispatch modes, single consumption of the saved `FACTORY BUILDER READY` reply, and multi-issue recovery isolation in `packages/server/src/server/factory/lean/pause-resume-continuity.test.ts` and `packages/server/src/server/factory/lean/shadow-observations.test.ts`.
