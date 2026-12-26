import { useMemo } from "react";
import equal from "fast-deep-equal";
import { create } from "zustand";
import { useStoreWithEqualityFn } from "zustand/traditional";
import { useSessionStore } from "@/stores/session-store";
import { useProviderSubagentStore } from "./provider-store";
import { isClearableSubagent } from "./row-group";
import {
  countActiveProviderSubagentsForParent,
  selectProviderSubagentsForParent,
  useProviderSubagentsRefresh,
  type ProviderSubagentRow,
} from "./select";
import { groupSubagentRows } from "./track-presentation";

/**
 * The helpers a thread's provider runs inside it. They are not threads: the Host lists them only
 * when asked, so a folded thread says how many are working and asks for nothing.
 */
export interface SystemHelpers {
  /** Failed first, then working, then finished, the newest first in each. */
  rows: readonly ProviderSubagentRow[];
  working: number;
  /** What Clear finished takes off the list. */
  finishedIds: readonly string[];
  /** These stay until dismissed, one by one or together from the thread's menu. */
  failedIds: readonly string[];
}

type ProviderSubagentSnapshot = ReturnType<typeof useProviderSubagentStore.getState>;

const NO_HELPERS: SystemHelpers = { rows: [], working: 0, finishedIds: [], failedIds: [] };

function readSystemHelpers(
  state: ProviderSubagentSnapshot,
  params: { serverId: string; parentAgentId: string },
  nestingSupported: boolean,
): SystemHelpers {
  const listed = selectProviderSubagentsForParent(state, params, true, nestingSupported);
  if (listed.length === 0) return NO_HELPERS;
  const groups = groupSubagentRows(listed);
  const rows = [...groups.needsYou, ...groups.working, ...groups.finished].filter(
    (row) => row.kind === "provider",
  );
  return {
    rows,
    working: rows.filter((row) => row.status === "running").length,
    finishedIds: rows.filter(isClearableSubagent).map((row) => row.id),
    failedIds: rows.filter((row) => row.status === "failed").map((row) => row.id),
  };
}

function useHelperFeatures(serverId: string): { supported: boolean; nesting: boolean } {
  const supported = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.providerSubagents === true,
  );
  const nesting = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.providerSubagentNesting === true,
  );
  return { supported, nesting };
}

/** The helpers this app knows for a thread. It reads them, and asks the Host for none. */
export function useSystemHelpers(serverId: string, parentAgentId: string): SystemHelpers {
  const { supported, nesting } = useHelperFeatures(serverId);
  const select = useMemo(() => {
    let read: { from: ProviderSubagentSnapshot; helpers: SystemHelpers } | null = null;
    return (state: ProviderSubagentSnapshot): SystemHelpers => {
      if (!supported) return NO_HELPERS;
      // A helper's own progress changes the store many times a second, but none of these two.
      const unchanged =
        read !== null &&
        read.from.descriptors === state.descriptors &&
        read.from.hiddenFromTrack === state.hiddenFromTrack;
      if (read === null || !unchanged) {
        read = {
          from: state,
          helpers: readSystemHelpers(state, { serverId, parentAgentId }, nesting),
        };
      }
      return read.helpers;
    };
  }, [nesting, parentAgentId, serverId, supported]);
  return useStoreWithEqualityFn(useProviderSubagentStore, select, equal);
}

/** Asks the Host for a thread's helpers while its section is open, and keeps them for the next time. */
export function SystemHelpersRequest({
  serverId,
  parentAgentId,
}: {
  serverId: string;
  parentAgentId: string;
}): null {
  useProviderSubagentsRefresh(serverId, parentAgentId);
  return null;
}

/** How many of a thread's helpers are working, which its Host reports for every thread. */
export function useWorkingSystemHelpers(serverId: string, agentId: string): number {
  const { supported, nesting } = useHelperFeatures(serverId);
  // COMPAT(agentSnapshotBadgeCounts): added 2026-12-15, remove fallback after 2027-06-15
  // once daemon floor advertises agentSnapshotBadgeCounts.
  const reported = useSessionStore((state) => {
    const session = state.sessions[serverId];
    if (session?.serverInfo?.features?.agentSnapshotBadgeCounts !== true) return null;
    return session.agents.get(agentId)?.activeProviderSubagentCount ?? 0;
  });
  const listed = useProviderSubagentStore((state) =>
    reported === null
      ? countActiveProviderSubagentsForParent(
          state,
          { serverId, parentAgentId: agentId },
          supported,
          nesting,
        )
      : 0,
  );
  return supported ? (reported ?? listed) : 0;
}

export function systemHelperParentKey(serverId: string, agentId: string): string {
  return `${serverId}\0${agentId}`;
}

/** Threads with a helper this app has listed and the owner has not cleared, by their key. */
export function selectSystemHelperParents(
  state: Pick<ProviderSubagentSnapshot, "descriptors" | "hiddenFromTrack">,
): ReadonlySet<string> {
  const parents = new Set<string>();
  for (const [key, helper] of state.descriptors) {
    // A helper another helper started is listed in that one's activity.
    if ((helper.parentSubagentId ?? null) !== null || state.hiddenFromTrack.has(key)) continue;
    parents.add(key.slice(0, key.length - helper.id.length - 1));
  }
  return parents;
}

function sameKeys(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  return left === right || (left.size === right.size && [...left].every((key) => right.has(key)));
}

let parentsRead: { from: ProviderSubagentSnapshot; parents: ReadonlySet<string> } | null = null;

/** Walks the helpers once per change, for every row that asks. */
function readParents(state: ProviderSubagentSnapshot): ReadonlySet<string> {
  if (
    parentsRead === null ||
    parentsRead.from.descriptors !== state.descriptors ||
    parentsRead.from.hiddenFromTrack !== state.hiddenFromTrack
  ) {
    parentsRead = { from: state, parents: selectSystemHelperParents(state) };
  }
  return parentsRead.parents;
}

/** `selectSystemHelperParents`, once for a whole list. */
export function useSystemHelperParents(): ReadonlySet<string> {
  return useStoreWithEqualityFn(useProviderSubagentStore, readParents, sameKeys);
}

/** Whether a thread has a system sub-agent to show: one at work, or one this app has listed. */
export function useHasSystemHelpers(serverId: string, agentId: string): boolean {
  const working = useWorkingSystemHelpers(serverId, agentId) > 0;
  const key = systemHelperParentKey(serverId, agentId);
  const listed = useProviderSubagentStore((state) => readParents(state).has(key));
  return working || listed;
}

/** Takes stopped helpers off a thread's list until the app reloads. Their sessions stay. */
export function clearSystemHelpers(
  serverId: string,
  parentAgentId: string,
  ids: readonly string[],
): void {
  useProviderSubagentStore.getState().hideFromTrack(serverId, parentAgentId, ids);
}

interface SystemHelperFoldState {
  /** The owner's choice for a thread's section, by `systemHelperParentKey`. This run only. */
  opened: Readonly<Record<string, boolean>>;
  setOpened: (key: string, opened: boolean) => void;
}

export const useSystemHelperFoldStore = create<SystemHelperFoldState>((set) => ({
  opened: {},
  setOpened: (key, opened) => set((state) => ({ opened: { ...state.opened, [key]: opened } })),
}));
