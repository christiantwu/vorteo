import { useCallback, useMemo } from "react";
import { Text } from "react-native";
import equal from "fast-deep-equal";
import { ChevronRight } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useStoreWithEqualityFn } from "zustand/traditional";
import { TaskCardRowIcon } from "@/agent-stream/task-card-row";
import {
  TASK_CARD_ICON_CENTER,
  TASK_CARD_TOUCH_ROW_HEIGHT,
  taskCardDepthSurfaceStyle,
  taskCardStyles,
} from "@/agent-stream/task-card-styles";
import { useIsDepthDeclared, useIsDockedChrome } from "@/appearance/shape";
import {
  countThreadFamily,
  useSidebarSubagentFoldStore,
  type ThreadFamilyCounts,
} from "@/components/sidebar/thread-outline-model";
import { StatusMark } from "@/components/status-mark";
import { PressHighlight } from "@/components/ui/press-highlight";
import { showFolderList } from "@/folders-view/directories/show-folder-list";
import { treeThreadEntry } from "@/folders-view/model/tree-wire";
import { useThreadFamilyRequest } from "@/folders-view/state/reveal-on-open";
import { useFolderThreadFoldStore } from "@/folders-view/state/thread-fold-store";
import { usePendingArchiveAgentKeys } from "@/hooks/use-archive-agent";
import { usePanelStore } from "@/stores/panel-store";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { selectWorkspaceStructureProjects } from "@/stores/session-store-hooks/selectors";
import { useSidebarCollapsedSectionsStore } from "@/stores/sidebar-collapsed-sections-store";
import { useSidebarThreadFoldStore } from "@/stores/sidebar-thread-fold-store";
import { hoverStyle } from "@/styles/hover";
import type { Theme } from "@/styles/theme";
import {
  aggregateSidebarStatusKeyStates,
  type SidebarStatusKeyState,
} from "@/utils/sidebar-agent-state";
import { selectStartedThreadStates } from "./select";
import { useSystemHelpers, useWorkingSystemHelpers } from "./system-helpers";

const ThemedChevronRight = withUnistyles(ChevronRight);
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

interface ThreadFamily extends ThreadFamilyCounts {
  /** The most urgent state among the started threads. */
  state: SidebarStatusKeyState;
}

type SessionStoreSnapshot = ReturnType<typeof useSessionStore.getState>;

/** Counts again only when the host's threads change, not on every stream tick. */
function createThreadFamilySelector(
  serverId: string,
  agentId: string,
  startedThreadsReadDone: boolean,
  pendingArchive: ReadonlySet<string>,
) {
  let counted: { agents: ReadonlyMap<string, Agent> | undefined; family: ThreadFamily } | null =
    null;
  return (state: SessionStoreSnapshot): ThreadFamily => {
    const agents = state.sessions[serverId]?.agents;
    if (counted === null || counted.agents !== agents) {
      const params = { serverId, parentAgentId: agentId, startedThreadsReadDone };
      const states = selectStartedThreadStates(state, params, pendingArchive);
      const family = {
        ...countThreadFamily(states),
        state: aggregateSidebarStatusKeyStates(states),
      };
      counted = { agents, family };
    }
    return counted.family;
  };
}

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

function systemHelpersState(failed: number, working: number): SidebarStatusKeyState {
  if (failed > 0) return "failed";
  return working > 0 ? "running" : "done";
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

/**
 * One line for the threads this thread started and its system sub-agents, for layouts where the
 * sidebar that lists them is a closed drawer. It counts the threads as the thread's own sidebar row
 * does, apart from the runs of graphs that row also holds, and opens the drawer there.
 */
export function ThreadsStrip({ serverId, agentId }: { serverId: string; agentId: string }) {
  const { t } = useTranslation();
  const depthDeclared = useIsDepthDeclared();
  // The folder sidebar's own rule: the docked themes keep each started thread's state as it is.
  const startedThreadsReadDone = !useIsDockedChrome();
  const pendingArchive = usePendingArchiveAgentKeys();
  const selectFamily = useMemo(
    () => createThreadFamilySelector(serverId, agentId, startedThreadsReadDone, pendingArchive),
    [agentId, pendingArchive, serverId, startedThreadsReadDone],
  );
  const family = useStoreWithEqualityFn(useSessionStore, selectFamily, equal);
  const open = useCallback(() => showStartedThreads(serverId, agentId), [agentId, serverId]);
  const helpers = useSystemHelpers(serverId, agentId);
  // The Host reports how many work before it has listed them.
  const systemWorking = Math.max(helpers.working, useWorkingSystemHelpers(serverId, agentId));
  const systemCount = Math.max(helpers.rows.length, systemWorking);
  const { count, needYou, working } = family;
  if (count + systemCount === 0) return null;

  const needs: string[] = [];
  if (needYou > 0) needs.push(t("sidebar.threadFamily.needYou", { count: needYou }));
  if (working > 0) needs.push(t("sidebar.threadFamily.working", { count: working }));
  // The line has room for the short name; a screen reader hears the full one.
  const system = t("subagents.providerShort", { count: systemCount });
  const systemName = t("subagents.providerCount", { count: systemCount });
  let state = family.state;
  let total = count === 1 ? t("subagents.pillLabelOne") : t("subagents.pillLabelMany", { count });
  let started = t("sidebar.threadFamily.started", { count });
  if (count === 0) {
    total = system;
    started = systemName;
    const failed = helpers.failedIds.length;
    if (failed > 0) needs.push(t("subagents.pillLabelFailed", { count: failed }));
    if (systemWorking > 0) needs.push(t("subagents.pillLabelWorking", { count: systemWorking }));
    state = systemHelpersState(failed, systemWorking);
  }
  const listsBoth = count > 0 && systemCount > 0;
  const shownNeeds = listsBoth ? [...needs, system] : needs;
  const spokenNeeds = listsBoth ? [...needs, systemName] : needs;
  const show = count === 0 ? "sidebar.threadFamily.showSystem" : "sidebar.threadFamily.show";
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityLabel={`${[started, ...spokenNeeds].join(", ")}. ${t(show)}`}
      onPress={open}
      style={[
        taskCardStyles.surface,
        taskCardDepthSurfaceStyle("card", depthDeclared),
        styles.strip,
      ]}
      highlightStyle={styles.pressed}
      testID="threads-strip"
    >
      <TaskCardRowIcon>
        <StatusMark state={state} surface="surface1" />
      </TaskCardRowIcon>
      <Text style={styles.counts} numberOfLines={1}>
        <Text style={styles.total}>{total}</Text>
        {shownNeeds.map((need) => ` · ${need}`).join("")}
      </Text>
      <ThemedChevronRight size={14} uniProps={mutedColorMapping} />
    </PressHighlight>
  );
}

const styles = StyleSheet.create((theme) => ({
  strip: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    minHeight: TASK_CARD_TOUCH_ROW_HEIGHT,
    // Centers the arrow under the cards' right-hand heading controls.
    paddingRight: TASK_CARD_ICON_CENTER - 7,
    ...hoverStyle({ backgroundColor: theme.colors.cardHeaderHover }),
  },
  pressed: { backgroundColor: theme.colors.cardHeaderHover },
  counts: {
    flex: 1,
    minWidth: 0,
    fontSize: theme.fontSize.base,
    color: theme.colors.foregroundMuted,
  },
  total: { color: theme.colors.foreground },
}));
