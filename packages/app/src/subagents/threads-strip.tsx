import { useSidebarSubagentFoldStore } from "@/components/sidebar/thread-outline-model";
import { showFolderList } from "@/folders-view/directories/show-folder-list";
import { treeThreadEntry } from "@/folders-view/model/tree-wire";
import { useThreadFamilyRequest } from "@/folders-view/state/reveal-on-open";
import { useFolderThreadFoldStore } from "@/folders-view/state/thread-fold-store";
import { usePanelStore } from "@/stores/panel-store";
import { useSessionStore } from "@/stores/session-store";
import { selectWorkspaceStructureProjects } from "@/stores/session-store-hooks/selectors";
import { useSidebarCollapsedSectionsStore } from "@/stores/sidebar-collapsed-sections-store";
import { useSidebarThreadFoldStore } from "@/stores/sidebar-thread-fold-store";

/**
 * A Host that does not file threads in folders lists started threads under their Project and Space,
 * by folds of its own.
 */
function unfoldInOlderList(serverId: string, agentId: string): void {
  useSidebarSubagentFoldStore.getState().setParentExpanded(agentId, true);
  const state = useSessionStore.getState();
  const workspaceId = state.sessions[serverId]?.agents.get(agentId)?.workspaceId;
  if (!workspaceId) return;
  const workspaceKey = `${serverId}:${workspaceId}`;
  useSidebarThreadFoldStore.getState().openWorkspaceThreads(workspaceKey);
  const projects = selectWorkspaceStructureProjects(state, Object.keys(state.sessions));
  const project = projects.find((item) => item.workspaceKeys.includes(workspaceKey));
  const folds = useSidebarCollapsedSectionsStore.getState();
  if (project && folds.collapsedProjectKeys.has(project.viewKey)) {
    folds.setProjectCollapsed(project.viewKey, false);
  }
}

/** Opens the phone's sidebar drawer at a thread, with what is under it folded out. */
export function showStartedThreads(serverId: string, agentId: string): void {
  const threadKey = treeThreadEntry(serverId, agentId);
  useFolderThreadFoldStore.getState().setFolded(threadKey, false);
  // Active and By directory do not list started threads. The request comes after, for Active also
  // follows the opened thread and would use it up.
  showFolderList();
  useThreadFamilyRequest.setState({ key: threadKey });
  unfoldInOlderList(serverId, agentId);
  usePanelStore.getState().openAgentListForLayout({ isCompact: true });
}
