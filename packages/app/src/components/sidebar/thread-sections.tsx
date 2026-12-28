import { useCallback, useMemo, useState } from "react";
import { View, type LayoutChangeEvent } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { shallow } from "zustand/shallow";
import { useStoreWithEqualityFn } from "zustand/traditional";
import { TaskCardIcon } from "@/agent-stream/task-card-icon";
import { useIsDockedChrome } from "@/appearance/shape";
import { FadingSingleLineText } from "@/components/ui/fading-single-line-text";
import { SegmentedControl, type SegmentedControlOption } from "@/components/ui/segmented-control";
import { selectPendingArchiveAgentIds, usePendingArchiveState } from "@/hooks/use-archive-agent";
import { useSessionStore } from "@/stores/session-store";
import {
  openThreadSection,
  showThreadSection,
  useSidebarViewStore,
  type ThreadSection,
} from "@/stores/sidebar-view-store";
import { threadRowBuilder } from "@/utils/workspace-agent-activity";
import { useVortonTouch } from "@/vorton-touch";
import { reportsFinishedTerminals } from "@/workspace-status";
import { SIDEBAR_UNIFIED_LEADING_SLOT } from "./icon-metrics";
import { SIDEBAR_ROW_INSET } from "./indent";
import { useSidebarScrollTop } from "./list-reach";
import { useSidebarModel } from "./sidebar-model";
import { SIDEBAR_COUNTS_WIDTH, useSidebarWidth } from "./sidebar-width";

export const THREAD_SECTION_HEADING_ID = "thread-section-heading";
const HEADING_ICON = <TaskCardIcon kind="messages" sidebar />;
/** Icon slot (19px) + trailing gap (8px) needed to keep the Threads icon beside Active / All. */
const HEADING_ICON_MIN_WIDTH = SIDEBAR_UNIFIED_LEADING_SLOT + 8;

// Remember the latest measured heading widths so StickyThreadSectionHeading mounts cleanly
// without flashing when the inline heading scrolls out of view.
const lastHeadingMetrics = { rowWidth: 0, choiceWidth: 0 };

/** The lists' full names, for where the choice stands without its heading. */
export const THREAD_SECTION_TITLES: Record<ThreadSection, string> = {
  active: "Active threads",
  all: "All threads",
};

/**
 * Whether one heading above the threads chooses between the two lists. A docked frame keeps its
 * one list and the grouping choice in its menu.
 */
export function useHasThreadSections(): boolean {
  return !useIsDockedChrome();
}

/** The chosen one of the two lists. The saved grouping is its only record, so one always is. */
export function useOpenThreadSection(): ThreadSection {
  return useSidebarViewStore((state) => openThreadSection(state.groupMode));
}

/** How many threads each list speaks for: every thread listed, and those not simply idle. */
function useThreadSectionCounts(): Record<ThreadSection, number> {
  const { projects, workspaceEntriesByKey } = useSidebarModel();
  const pending = usePendingArchiveState();
  const workspaces = useMemo(() => {
    const shown = new Map<string, { serverId: string; workspaceId: string }>();
    const add = (serverId: string, workspaceId: string) =>
      shown.set(JSON.stringify([serverId, workspaceId]), { serverId, workspaceId });
    for (const entry of workspaceEntriesByKey.values()) add(entry.serverId, entry.workspaceId);
    for (const placement of projects.flatMap((project) => project.workspaces)) {
      if (!workspaceEntriesByKey.has(placement.workspaceKey)) continue;
      for (const id of placement.managedWorkspaceIds ?? []) add(placement.serverId, id);
    }
    return [...shown.values()];
  }, [projects, workspaceEntriesByKey]);
  const pendingByServer = useMemo(
    () =>
      new Map(
        workspaces.map(({ serverId }) => [
          serverId,
          selectPendingArchiveAgentIds(pending, serverId),
        ]),
      ),
    [pending, workspaces],
  );
  return useStoreWithEqualityFn(
    useSessionStore,
    (state) => {
      const counts = { active: 0, all: 0 };
      for (const { serverId, workspaceId } of workspaces) {
        const session = state.sessions[serverId];
        if (!session?.agents) continue;
        const buildRows = threadRowBuilder(reportsFinishedTerminals(session));
        const rows = buildRows(session.agents, workspaceId, pendingByServer.get(serverId));
        counts.all += rows.length;
        counts.active += rows.filter((row) => row.state !== "done").length;
      }
      return counts;
    },
    shallow,
  );
}

function useThreadSectionOptions(): SegmentedControlOption<ThreadSection>[] {
  const { active, all } = useThreadSectionCounts();
  const showCounts = useSidebarWidth() >= SIDEBAR_COUNTS_WIDTH;
  return useMemo(
    () => [
      {
        value: "active",
        label: "Active",
        count: showCounts ? active : undefined,
        accessibilityLabel: `Active, ${active} not idle`,
        testID: "thread-section-active",
      },
      {
        value: "all",
        label: "All",
        count: showCounts ? all : undefined,
        accessibilityLabel: `All, ${all}`,
        testID: "thread-section-all",
      },
    ],
    [active, all, showCounts],
  );
}

/**
 * The one heading above the threads: a choice between the active ones and all of them, whose list
 * follows. As the sidebar narrows, the Threads icon stays on the left, Active / All stays
 * right-aligned, and the "Threads" label fades smoothly instead of truncating with ellipses; only
 * if even the icon + toggle cannot fit does the toggle center on its own.
 */
export function ThreadSectionHeading({ inline = true }: { inline?: boolean } = {}) {
  const open = useOpenThreadSection();
  const options = useThreadSectionOptions();
  const touch = useVortonTouch();
  const [rowWidth, setRowWidth] = useState(lastHeadingMetrics.rowWidth);
  const [choiceWidth, setChoiceWidth] = useState(lastHeadingMetrics.choiceWidth);
  const handleRowLayout = useCallback((event: LayoutChangeEvent) => {
    const next = Math.floor(event.nativeEvent.layout.width);
    if (next > 0) {
      lastHeadingMetrics.rowWidth = next;
      setRowWidth((current) => (current === next ? current : next));
    }
  }, []);
  const handleChoiceLayout = useCallback((event: LayoutChangeEvent) => {
    const next = Math.ceil(event.nativeEvent.layout.width);
    if (next > 0) {
      lastHeadingMetrics.choiceWidth = next;
      setChoiceWidth((current) => (current === next ? current : next));
    }
  }, []);
  const availableWidth = Math.max(0, rowWidth - SIDEBAR_ROW_INSET);
  const showLeading =
    rowWidth === 0 || choiceWidth === 0 || choiceWidth + HEADING_ICON_MIN_WIDTH <= availableWidth;
  const cell = touch ? styles.cellTouch : styles.cell;
  return (
    <View
      onLayout={handleRowLayout}
      style={[
        styles.heading,
        !showLeading && styles.headingCentered,
        inline && styles.headingSpaced,
        touch ? styles.headingTouch : styles.headingDesktop,
      ]}
      testID={THREAD_SECTION_HEADING_ID}
    >
      {showLeading ? (
        <View style={[cell, styles.name]} aria-hidden>
          {HEADING_ICON}
          <FadingSingleLineText containerStyle={styles.titleClip} style={styles.title}>
            Threads
          </FadingSingleLineText>
        </View>
      ) : null}
      <View style={cell} onLayout={handleChoiceLayout}>
        <SegmentedControl
          options={options}
          value={open}
          onValueChange={showThreadSection}
          size="sm"
          compactTouch={touch}
          accessibilityLabel="Threads"
          testID="thread-section-choice"
        />
      </View>
    </View>
  );
}

/**
 * The same heading over the top of the list once its own has scrolled out of view. The phone
 * drawer uses it; on desktop, scrolled lists already show the chosen thread section.
 */
export function StickyThreadSectionHeading() {
  const pastTopBlock = useSidebarScrollTop((state) => state.pastTopBlock);
  if (!pastTopBlock) return null;
  return (
    <View style={styles.sticky} testID="thread-section-sticky">
      <ThreadSectionHeading inline={false} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  heading: {
    flexDirection: "row",
    flexWrap: "nowrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    overflow: "hidden",
    paddingLeft: SIDEBAR_ROW_INSET,
    paddingRight: 0,
  },
  headingCentered: {
    flexDirection: "row",
    flexWrap: "nowrap",
    justifyContent: "center",
    paddingLeft: theme.spacing[2],
    paddingRight: theme.spacing[2],
  },
  // Matches the visual breathing room between the collapse-sidebar toolbar button and Dashboard.
  headingSpaced: {
    marginTop: theme.docked ? 0 : theme.spacing[2],
    marginBottom: theme.docked ? 0 : theme.spacing[1.5],
  },
  headingDesktop: { height: 36 },
  headingTouch: { height: 44 },
  cell: { height: 36, justifyContent: "center", flexShrink: 0 },
  cellTouch: { height: 44, justifyContent: "center", flexShrink: 0 },
  // As the headings of the sections above it: the same icon column, gap and calm fading title.
  name: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    flex: 1,
    minWidth: 0,
  },
  titleClip: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    color: theme.colors.foregroundExtraMuted,
    fontSize: theme.fontSize.base,
    flexShrink: 1,
    minWidth: 0,
  },
  sticky: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 2,
    backgroundColor: theme.colors.surfaceSidebar,
  },
}));
