import type { OpenInSidePanePreferences } from "@/hooks/use-settings";
import {
  findWorkspaceTabHome,
  navigateToWorkspace,
} from "@/stores/navigation-active-workspace-store";
import { collectAllTabs, useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { navigateToAgent, shownWorkspaceIdOf } from "@/utils/navigate-to-agent";
import { openPreferredWorkspaceTarget } from "@/workspace-tabs/open-beside";

/**
 * Opens a system sub-agent's activity from a list outside its thread: the thread first, and then
 * the sub-agent from it, as the thread's own launch rows do. Going back then leads to the thread.
 */
export function openSystemHelper(input: {
  serverId: string;
  parentAgentId: string;
  subagentId: string;
  preferences: OpenInSidePanePreferences;
}): void {
  const { serverId, parentAgentId, subagentId, preferences } = input;
  navigateToAgent({ serverId, agentId: parentAgentId });
  const workspaceId = shownWorkspaceIdOf({ serverId, agentId: parentAgentId });
  if (workspaceId === null) return;
  const target = { kind: "provider_subagent", parentAgentId, subagentId } as const;
  const home = findWorkspaceTabHome({ serverId, workspaceId, target });
  if (home === null) {
    // The workspace is still loading: it opens this one once it can.
    navigateToWorkspace({ serverId, workspaceId, target });
    return;
  }
  const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[home.workspaceKey];
  const parentTab = layout
    ? collectAllTabs(layout.root).find(
        (tab) => tab.target.kind === "agent" && tab.target.agentId === parentAgentId,
      )
    : undefined;
  openPreferredWorkspaceTarget({
    workspaceKey: home.workspaceKey,
    target: home.target,
    source: "subagents",
    preferences,
    parentTabId: parentTab?.tabId,
  });
}
