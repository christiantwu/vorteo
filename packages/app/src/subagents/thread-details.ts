import { useCallback, useMemo } from "react";
import equal from "fast-deep-equal";
import { useStoreWithEqualityFn } from "zustand/traditional";
import { useAgentProfiles } from "@/agent-profiles/internal/use-agent-profiles";
import { useSessionStore } from "@/stores/session-store";
import { describeAgentRuntime, selectManagedWorkerFacts } from "./select";
import { describeSubagentUsage } from "./track-presentation";

/** What a hover adds about a thread that its row has no room for. */
export interface ThreadDetails {
  /** Its profile, model and effort, whichever its Host reports. */
  runsOn: string | null;
  /** Its latest reported tokens, context and cost, a line each. */
  usage: readonly string[];
  /** What it waits for, while something on its record or a thread under it holds it. */
  waitReason: string | null;
}

const NO_DETAILS: ThreadDetails = { runsOn: null, usage: [], waitReason: null };

/** Read it where the hover is drawn, so a row at rest does not follow its thread's usage. */
export function useThreadDetails(serverId: string, agentId: string): ThreadDetails {
  const { profiles, legacyProfiles } = useAgentProfiles(serverId);
  const definitions = useMemo(
    () => [...(profiles ?? []), ...legacyProfiles],
    [profiles, legacyProfiles],
  );
  const select = useCallback(
    (state: ReturnType<typeof useSessionStore.getState>): ThreadDetails => {
      const agent = state.sessions[serverId]?.agents.get(agentId);
      if (!agent) return NO_DETAILS;
      const { profile, model, effort } = describeAgentRuntime(agent, definitions);
      return {
        runsOn: [profile, model, effort].filter(Boolean).join(" · ") || null,
        usage: describeSubagentUsage(agent.lastUsage),
        waitReason: selectManagedWorkerFacts(state, agent).waitReason ?? null,
      };
    },
    [agentId, definitions, serverId],
  );
  return useStoreWithEqualityFn(useSessionStore, select, equal);
}
