### Maintenance

- Built the live Factory runner bridge inside `factory/lean/graph-live/` (atomic `Clear to build` go-write with overlap recheck, ledger evidence bridge for untouched `merge-gate.ts`, same-thread Build repair reuse across restarts, and hold/pause synchronization behind the verified 20-match `mode: "live"` gate), verified with an in-memory end-to-end drill suite and still disconnected from `bootstrap.ts` and `runs/daemon/open.ts`.

## Maintenance review

Built the live Factory runner bridge inside `packages/server/src/server/factory/lean/graph-live/` (`clear-to-build-go.ts`, `evidence-bridge.ts`, `build-thread.ts`, `live-runner.ts`) with an optional `action` doer slot in `runs/ports/router.ts` and `runs/service.ts` (`StartServiceRunInput.allowBuiltInActions`, defaulting to `false`). Still disconnected from `packages/server/src/server/bootstrap.ts` and `packages/server/src/server/runs/daemon/open.ts`; `openGraphRuns`, `stepsWithoutDoer(ONE_ISSUE_GRAPH)`, and all thread `startRun` calls continue refusing all six `FACTORY_ACTIONS`. `packages/server/src/server/factory/lean/merge-gate.ts` is untouched. Live cutover remains strictly off until the seven scratch-repo drills pass and the owner explicitly opts in. No protocol, wire schema, or stored-format breaking change. README overview and onboarding are unchanged. Rollback: revert this commit.
