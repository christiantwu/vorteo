### Maintenance

- Service-owned threadless graph runs now advertise their optional `questionAgentId` on run summaries and details, and clicking a `needsInput` step in the app opens that routed question thread (falling back to `startedByAgentId` for thread-started runs). Graph runs stay off unless a Host turns them on.

## Maintenance review

Milestone 6 Slice 6C Commit 1. Added optional `questionAgentId?: string` to `GraphRunSummarySchema` (inherited by `GraphRunDetailSchema`) in `packages/protocol/src/graph-runs.ts`; populated it in `packages/server/src/server/runs/view/run-view.ts` (`summarize` and `damagedRun`) when distinct from `startedByAgentId` while keeping `startedByAgentId` omitted for threadless runs; updated `packages/app/src/graph-runs/step-press.ts` (`questionThreadOf`, `useRunPlace`) and `packages/app/src/graph-flows/board/task-card.tsx` to route via `run.questionAgentId ?? run.startedByAgentId`. Wire compatibility: new optional field is stripped by older apps (`z.object`) and older daemons omit it cleanly while the app falls back to `startedByAgentId`. Added unit tests in `packages/server/src/server/runs/view/run-view.test.ts` and `packages/app/src/graph-runs/step-press.test.ts`. Updated `docs/graph-engine.md` and `docs/vorteo-customizations.md`. README unchanged because graph runs stay off unless a Host turns them on.
