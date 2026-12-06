import type { PreviewVersion } from "@getpaseo/protocol/previews";
import { useMemo } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useShallow } from "zustand/shallow";
import { TaskCardIcon } from "@/agent-stream/task-card-icon";
import { taskCardStyles } from "@/agent-stream/task-card-styles";
import { GlobalCard } from "@/components/sidebar/global-card-shell";
import { useHosts } from "@/runtime/host-runtime";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import {
  indexLatestLiveUrlsByOrigin,
  LivePreviewRow,
  normalizeOrigin,
  scriptPublicPreviewUrl,
  type LivePreviewRowItem,
} from "./live-preview-rows";
import { useGlobalLivePreviews } from "./use-previews";

const HEADING_ICON = <TaskCardIcon kind="livePreviews" />;

type SessionState = ReturnType<typeof useSessionStore.getState>;
type HostSession = NonNullable<SessionState["sessions"][string]>;
type HostPreviewSources = Array<string | HostSession["workspaces"] | boolean>;

interface HostPreviewEntry {
  serverId: string;
  workspaces: HostSession["workspaces"];
  artifactsV2: boolean;
}

function selectPreviewHostSources(state: SessionState): HostPreviewSources {
  const sources: HostPreviewSources = [];
  for (const [serverId, session] of Object.entries(state.sessions)) {
    if (!session) continue;
    sources.push(serverId, session.workspaces, session.serverInfo?.features?.artifactsV2 === true);
  }
  return sources;
}

function resolveProjectLabel(workspace: WorkspaceDescriptor): string {
  return (
    workspace.projectCustomName?.trim() ||
    workspace.projectDisplayName?.trim() ||
    workspace.title?.trim() ||
    workspace.name
  );
}

function previewRank(item: LivePreviewRowItem): number {
  const state = item.script?.preview?.state;
  if (state === "ready" && item.script?.lifecycle === "running") return 0;
  if (state === "starting") return 1;
  if (state === "not_responding") return 2;
  return 3;
}

function collectHostLivePreviews(
  entry: HostPreviewEntry,
  hostLabel: string,
  metaVersions: readonly PreviewVersion[],
): LivePreviewRowItem[] {
  const latestByOrigin = indexLatestLiveUrlsByOrigin(metaVersions);
  const rows: LivePreviewRowItem[] = [];
  for (const workspace of entry.workspaces.values()) {
    for (const script of workspace.scripts) {
      if (script.type !== "service" || !script.preview) continue;
      const url = scriptPublicPreviewUrl(script);
      if (!url) continue;
      const origin = normalizeOrigin(url);
      const meta = origin ? latestByOrigin.get(origin) : undefined;
      rows.push({
        key: `${entry.serverId}:${workspace.id}:${script.scriptName}`,
        serverId: entry.serverId,
        workspaceId: workspace.id,
        script,
        title: meta?.title ?? script.scriptName,
        description: meta?.description ?? meta?.note ?? null,
        url: meta?.liveUrl ?? url,
        projectLabel: resolveProjectLabel(workspace),
        workspaceTitle: workspace.title ?? workspace.name,
        hostLabel,
        artifactVersionId: meta?.id,
        artifactLineage: meta?.lineage,
      });
    }
  }
  return rows;
}

function collectGlobalLivePreviews(
  hostEntries: readonly HostPreviewEntry[],
  hostLabels: ReadonlyMap<string, string>,
  metaByHost: ReadonlyMap<string, readonly PreviewVersion[]>,
): LivePreviewRowItem[] {
  const collected: LivePreviewRowItem[] = [];
  const hostsWithPreviews = new Set<string>();
  for (const entry of hostEntries) {
    const label = hostLabels.get(entry.serverId) ?? entry.serverId;
    const rows = collectHostLivePreviews(entry, label, metaByHost.get(entry.serverId) ?? []);
    if (rows.length > 0) hostsWithPreviews.add(entry.serverId);
    collected.push(...rows);
  }
  if (hostsWithPreviews.size <= 1) {
    for (const item of collected) item.hostLabel = null;
  }
  return collected.sort(
    (a, b) => previewRank(a) - previewRank(b) || a.title.localeCompare(b.title),
  );
}

/**
 * Global accordion in the bottom-left sidebar sitting directly above Open questions.
 * Lists every managed Tailscale live preview across all workspaces and connected hosts so
 * the owner can inspect, open, shut down (to free system resources), or restart any preview
 * with a single click from one place.
 */
export function GlobalLivePreviewsCard() {
  const sources = useSessionStore(useShallow(selectPreviewHostSources));
  const hosts = useHosts();

  const hostEntries = useMemo(() => {
    const list: HostPreviewEntry[] = [];
    for (let i = 0; i < sources.length; i += 3) {
      list.push({
        serverId: sources[i] as string,
        workspaces: sources[i + 1] as HostSession["workspaces"],
        artifactsV2: Boolean(sources[i + 2]),
      });
    }
    return list;
  }, [sources]);

  const meta0 = useGlobalLivePreviews(
    hostEntries[0]?.serverId ?? "",
    Boolean(hostEntries[0]?.artifactsV2),
  ).data?.versions;
  const meta1 = useGlobalLivePreviews(
    hostEntries[1]?.serverId ?? "",
    Boolean(hostEntries[1]?.artifactsV2),
  ).data?.versions;
  const meta2 = useGlobalLivePreviews(
    hostEntries[2]?.serverId ?? "",
    Boolean(hostEntries[2]?.artifactsV2),
  ).data?.versions;
  const meta3 = useGlobalLivePreviews(
    hostEntries[3]?.serverId ?? "",
    Boolean(hostEntries[3]?.artifactsV2),
  ).data?.versions;

  const items = useMemo<LivePreviewRowItem[]>(() => {
    const labels = new Map(hosts.map((host) => [host.serverId, host.label]));
    const metaByHost = new Map<string, readonly PreviewVersion[]>();
    const metaSlots = [meta0, meta1, meta2, meta3];
    metaSlots.forEach((slot, idx) => {
      const entry = hostEntries[idx];
      if (entry && slot) metaByHost.set(entry.serverId, slot);
    });
    return collectGlobalLivePreviews(hostEntries, labels, metaByHost);
  }, [hostEntries, hosts, meta0, meta1, meta2, meta3]);

  if (items.length === 0) return null;

  const runningCount = items.filter(
    (item) => item.script?.preview?.state === "ready" && item.script.lifecycle === "running",
  ).length;

  return (
    <GlobalCard
      kind="globalPreviews"
      title="Live previews"
      icon={HEADING_ICON}
      count={items.length}
      countLabel={`${runningCount} active of ${items.length} live ${items.length === 1 ? "preview" : "previews"} across all workspaces`}
      testID="global-live-previews-card"
    >
      <View style={[styles.list, taskCardStyles.proseInset]}>
        {items.map((item) => (
          <LivePreviewRow
            key={item.key}
            item={item}
            compactContext
            testIDPrefix="global-live-preview"
          />
        ))}
      </View>
    </GlobalCard>
  );
}

const styles = StyleSheet.create((theme) => ({
  list: {
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[2],
  },
}));
