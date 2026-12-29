### Improved

- Replaced `timelineStore.getItems(agent.id).length` in `AgentManager.getMetricsSnapshot()` with an O(1) zero-allocation `getRowCount()` lookup, avoiding full timeline array cloning on every 30-second runtime metrics snapshot, and added `closedRetainedAgents` / `closedRetainedItems` counts so Host metrics show how many rows closed threads hold in memory.

## Maintenance review

Scope: `packages/server/src/server/agent/timeline-projection.ts`, `packages/server/src/server/agent/agent-timeline-store.ts`, `packages/server/src/server/agent/agent-manager.ts`, and `packages/server/src/server/agent/agent-metrics-rowcount.test.ts`. Pure read-only metrics optimization with no change to timeline retention or eviction behavior. Verified with `agent-metrics-rowcount.test.ts` and `agent-timeline-store.test.ts`, plus `oxlint`, `oxfmt`, and `typecheck`. README unchanged.
