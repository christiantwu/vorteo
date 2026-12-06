import type { PreviewVersion } from "@getpaseo/protocol/previews";
import { ExternalLink, Play, Power, RotateCw, Trash2 } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Text, View, type GestureResponderEvent } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useToast } from "@/contexts/toast-context";
import { previewRequestInFlight } from "@/preview-status/use-preview-description";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import type { Theme } from "@/styles/theme";
import { openExternalUrl } from "@/utils/open-external-url";

type WorkspaceScript = WorkspaceDescriptor["scripts"][number];

const ThemedExternalLink = withUnistyles(ExternalLink);
const ThemedTrash = withUnistyles(Trash2);
const mutedIcon = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const DISABLED_STATE = { disabled: true };
const ENABLED_STATE = { disabled: false };

export interface LivePreviewRowItem {
  key: string;
  serverId: string;
  workspaceId: string | null;
  script: WorkspaceScript | null;
  title: string;
  description: string | null;
  url: string;
  /** Optional project + host context shown in the global sidebar accordion. */
  projectLabel?: string | null;
  workspaceTitle?: string | null;
  hostLabel?: string | null;
  /** Registered live-url artifact version (if present) for dismissing stale entries. */
  artifactVersionId?: string;
  artifactLineage?: string;
}

export function normalizeOrigin(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function scriptPublicPreviewUrl(script: WorkspaceScript): string | null {
  return script.preview?.origin ?? script.publicProxyUrl ?? script.proxyUrl ?? null;
}

export function indexLatestLiveUrlsByLineage(
  versions: readonly PreviewVersion[],
): Map<string, PreviewVersion> {
  const latestByLineage = new Map<string, PreviewVersion>();
  for (const version of versions) {
    if (version.kind !== "url" || !version.liveUrl) continue;
    const key = `${version.workspaceId ?? version.agentId}\n${version.lineage}`;
    const existing = latestByLineage.get(key);
    if (!existing || version.number > existing.number || version.createdAt > existing.createdAt) {
      latestByLineage.set(key, version);
    }
  }
  return latestByLineage;
}

export function indexLatestLiveUrlsByOrigin(
  versions: readonly PreviewVersion[],
): Map<string, PreviewVersion> {
  const latestByOrigin = new Map<string, PreviewVersion>();
  for (const version of versions) {
    if (version.kind !== "url" || !version.liveUrl) continue;
    const origin = normalizeOrigin(version.liveUrl);
    if (!origin) continue;
    const existing = latestByOrigin.get(origin);
    if (!existing || version.createdAt > existing.createdAt) {
      latestByOrigin.set(origin, version);
    }
  }
  return latestByOrigin;
}

function buildScriptPreviewRow(
  serverId: string,
  workspaceId: string,
  script: WorkspaceScript,
  latestByOrigin: ReadonlyMap<string, PreviewVersion>,
  matchedOrigins: Set<string>,
): LivePreviewRowItem | null {
  if (script.type !== "service" || !script.preview) return null;
  const url = scriptPublicPreviewUrl(script);
  if (!url) return null;
  const origin = normalizeOrigin(url);
  const meta = origin ? latestByOrigin.get(origin) : undefined;
  if (origin && meta) matchedOrigins.add(origin);
  return {
    key: `script:${workspaceId}:${script.scriptName}`,
    serverId,
    workspaceId,
    script,
    title: meta?.title ?? script.scriptName,
    description: meta?.description ?? meta?.note ?? null,
    url: meta?.liveUrl ?? url,
    artifactVersionId: meta?.id,
    artifactLineage: meta?.lineage,
  };
}

/**
 * Combines a workspace's managed Tailscale preview services with any `kind: "url"` artifact
 * entries so every active or crashed/stopped live preview shows its agent-provided title and
 * description, and intentionally destroyed previews disappear cleanly.
 */
export function collectWorkspaceLivePreviews({
  serverId,
  workspace,
  urlVersions,
}: {
  serverId: string;
  workspace: WorkspaceDescriptor | undefined;
  urlVersions: readonly PreviewVersion[];
}): LivePreviewRowItem[] {
  const latestByOrigin = indexLatestLiveUrlsByOrigin(urlVersions);
  const matchedOrigins = new Set<string>();
  const rows: LivePreviewRowItem[] = [];

  if (workspace) {
    for (const script of workspace.scripts) {
      const row = buildScriptPreviewRow(
        serverId,
        workspace.id,
        script,
        latestByOrigin,
        matchedOrigins,
      );
      if (row) rows.push(row);
    }
  }

  const latestByLineage = indexLatestLiveUrlsByLineage(urlVersions);
  for (const version of latestByLineage.values()) {
    if (!version.liveUrl) continue;
    const origin = normalizeOrigin(version.liveUrl);
    if (origin && matchedOrigins.has(origin)) continue;
    rows.push({
      key: `url:${version.id}`,
      serverId,
      workspaceId: workspace?.id ?? version.workspaceId ?? null,
      script: null,
      title: version.title,
      description: version.description ?? version.note ?? null,
      url: version.liveUrl,
      artifactVersionId: version.id,
      artifactLineage: version.lineage,
    });
  }

  return rows;
}

type RowVisualState = "ready" | "starting" | "stopping" | "dead" | "stopped";

function resolveRowVisualState(
  script: WorkspaceScript | null,
  optimistic: "start" | "restart" | "stop" | null,
): RowVisualState {
  if (optimistic === "start" || optimistic === "restart") return "starting";
  if (optimistic === "stop") return "stopping";
  if (!script?.preview) return "ready";
  const { preview, lifecycle } = script;
  if (preview.restart?.status === "starting" || preview.state === "starting") return "starting";
  if (preview.restart?.status === "stopping") return "stopping";
  if (preview.state === "ready" && lifecycle === "running") return "ready";
  if (preview.state === "not_responding") return "dead";
  if (preview.state === "stopped") {
    if (preview.stopReason === "exited" || preview.stopReason === "daemon_restart") return "dead";
    return "stopped";
  }
  return lifecycle === "running" ? "ready" : "stopped";
}

function statusCaption(state: RowVisualState, script: WorkspaceScript | null): string | null {
  switch (state) {
    case "ready":
      return null;
    case "starting":
      return "Starting preview…";
    case "stopping":
      return "Shutting down…";
    case "dead":
      return script?.preview?.state === "not_responding"
        ? "Preview not responding"
        : "Preview process stopped unexpectedly";
    case "stopped":
      return "Preview shut down";
  }
}

function dotStyleForState(state: RowVisualState) {
  if (state === "ready") return styles.dotReady;
  if (state === "starting" || state === "stopping") return styles.dotBusy;
  if (state === "dead") return styles.dotDead;
  return styles.dotStopped;
}

function useLivePreviewControl(item: LivePreviewRowItem) {
  const toast = useToast();
  const client = useSessionStore((state) => state.sessions[item.serverId]?.client ?? null);
  const previewRestartSupported = useSessionStore(
    (state) => state.sessions[item.serverId]?.serverInfo?.features?.previewRestart === true,
  );
  const previewStopSupported = useSessionStore((state) => {
    const features = state.sessions[item.serverId]?.serverInfo?.features;
    return features?.previewStop === true && features?.previewStopOutcome === true;
  });

  // Optimistic local pending action so a spinner appears the exact millisecond the user clicks.
  const [optimistic, setOptimistic] = useState<"start" | "restart" | "stop" | null>(null);
  const brokerState = item.script?.preview?.state;
  const brokerRestartStatus = item.script?.preview?.restart?.status;

  useEffect(() => {
    if (!optimistic) return;
    if ((optimistic === "start" || optimistic === "restart") && brokerState === "ready") {
      setOptimistic(null);
      return;
    }
    if (optimistic === "stop" && brokerState === "stopped") {
      setOptimistic(null);
      return;
    }
    if (brokerRestartStatus === "failed" || brokerRestartStatus === "unconfirmed") {
      setOptimistic(null);
    }
  }, [brokerRestartStatus, brokerState, optimistic]);

  const runPreviewAction = useCallback(
    async (mode: "start" | "restart" | "stop") => {
      if (!client || !item.workspaceId || !item.script) return;
      setOptimistic(mode);
      try {
        if (previewRestartSupported && (mode !== "stop" || previewStopSupported)) {
          const result = await client.restartWorkspaceScriptPreview(
            item.workspaceId,
            item.script.scriptName,
            mode,
          );
          if (!result.accepted) {
            setOptimistic(null);
            toast.show(result.error ?? `Could not ${mode} preview.`, { variant: "error" });
          }
          return;
        }
        if (mode === "stop") {
          if (item.script.terminalId) await client.killTerminal(item.script.terminalId);
          return;
        }
        const started = await client.startWorkspaceScript(item.workspaceId, item.script.scriptName);
        if (started.error) {
          setOptimistic(null);
          toast.show(started.error, { variant: "error" });
        }
      } catch (error) {
        setOptimistic(null);
        toast.show(error instanceof Error ? error.message : `Could not ${mode} preview.`, {
          variant: "error",
        });
      }
    },
    [client, item.script, item.workspaceId, previewRestartSupported, previewStopSupported, toast],
  );

  const canControl = Boolean(client && item.workspaceId && item.script);
  return { optimistic, canControl, runPreviewAction };
}

function LivePreviewRowAction({
  item,
  canControl,
  busy,
  visualState,
  testIDPrefix,
  onPrimaryAction,
  onDismiss,
  canDismiss,
}: {
  item: LivePreviewRowItem;
  canControl: boolean;
  busy: boolean;
  visualState: RowVisualState;
  testIDPrefix: string;
  onPrimaryAction: () => void;
  onDismiss: () => void;
  canDismiss: boolean;
}) {
  if (!canControl) {
    if (!canDismiss) return null;
    return (
      <PressHighlight
        onPress={onDismiss}
        style={styles.dismissButton}
        accessibilityRole="button"
        accessibilityLabel={`Remove ${item.title}`}
      >
        <ThemedTrash size={14} uniProps={mutedIcon} />
      </PressHighlight>
    );
  }
  if (busy) {
    return (
      <View style={styles.spinnerBox} testID={`${testIDPrefix}-spinner-${item.key}`}>
        <ActivityIndicator size="small" />
      </View>
    );
  }
  if (visualState === "ready") {
    return (
      <Button
        variant="ghost"
        size="sm"
        leftIcon={Power}
        onPress={onPrimaryAction}
        accessibilityLabel={`Shut down ${item.title}`}
        testID={`${testIDPrefix}-stop-${item.key}`}
        style={styles.actionButton}
      >
        Shut down
      </Button>
    );
  }
  return (
    <Button
      variant="outline"
      size="sm"
      leftIcon={visualState === "dead" ? RotateCw : Play}
      onPress={onPrimaryAction}
      accessibilityLabel={`Start ${item.title}`}
      testID={`${testIDPrefix}-start-${item.key}`}
      style={styles.actionButton}
    >
      {visualState === "dead" ? "Restart" : "Start"}
    </Button>
  );
}

function formatDisplayUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`;
  } catch {
    return url;
  }
}

function nextActionMode(
  visualState: RowVisualState,
  script: WorkspaceScript | null,
): "start" | "restart" | "stop" {
  if (visualState === "ready") return "stop";
  if (visualState === "dead" && script?.lifecycle === "running") return "restart";
  return "start";
}

function isPreviewRowBusy(
  optimistic: "start" | "restart" | "stop" | null,
  visualState: RowVisualState,
  script: WorkspaceScript | null,
): boolean {
  if (optimistic !== null || visualState === "starting" || visualState === "stopping") return true;
  return Boolean(script?.preview && previewRequestInFlight(script.preview));
}

export function LivePreviewRow({
  item,
  compactContext = false,
  onDismissArtifact,
  testIDPrefix = "live-preview-row",
}: {
  item: LivePreviewRowItem;
  compactContext?: boolean;
  onDismissArtifact?: (versionId: string, lineage?: string) => void;
  testIDPrefix?: string;
}) {
  const { optimistic, canControl, runPreviewAction } = useLivePreviewControl(item);
  const visualState = resolveRowVisualState(item.script, optimistic);
  const busy = isPreviewRowBusy(optimistic, visualState, item.script);
  const disabled = visualState === "dead" || visualState === "stopped";

  const handleOpen = useCallback(
    (event: GestureResponderEvent) => {
      event.preventDefault?.();
      event.stopPropagation?.();
      if (!disabled) void openExternalUrl(item.url);
    },
    [disabled, item.url],
  );

  const handlePrimaryAction = useCallback(() => {
    if (!busy) void runPreviewAction(nextActionMode(visualState, item.script));
  }, [busy, item.script, runPreviewAction, visualState]);

  const handleDismiss = useCallback(() => {
    if (item.artifactVersionId) onDismissArtifact?.(item.artifactVersionId, item.artifactLineage);
  }, [item.artifactLineage, item.artifactVersionId, onDismissArtifact]);

  const displayUrl = useMemo(() => formatDisplayUrl(item.url), [item.url]);
  const caption = statusCaption(visualState, item.script);
  const originContext = compactContext
    ? [item.projectLabel, item.hostLabel].filter(Boolean).join(" · ")
    : null;

  return (
    <View
      style={[styles.row, disabled && styles.rowDisabled]}
      testID={`${testIDPrefix}-${item.key}`}
    >
      <View style={styles.main}>
        {originContext ? (
          <Text style={styles.origin} numberOfLines={1}>
            {originContext}
          </Text>
        ) : null}
        <PressHighlight
          disabled={disabled}
          onPress={handleOpen}
          accessibilityRole="link"
          accessibilityState={disabled ? DISABLED_STATE : ENABLED_STATE}
          accessibilityLabel={`${item.title}: ${item.url}`}
          style={styles.linkArea}
        >
          <View style={styles.titleLine}>
            <View style={[styles.dot, dotStyleForState(visualState)]} />
            <Text style={[styles.title, disabled && styles.strikethrough]} numberOfLines={1}>
              {item.title}
            </Text>
            {!disabled ? <ThemedExternalLink size={12} uniProps={mutedIcon} /> : null}
          </View>
          <Text style={[styles.url, disabled && styles.strikethrough]} numberOfLines={1}>
            {displayUrl}
          </Text>
          {item.description ? (
            <Text style={styles.description} numberOfLines={2}>
              {item.description}
            </Text>
          ) : null}
          {caption ? (
            <Text style={visualState === "dead" ? styles.statusDead : styles.statusMuted}>
              {caption}
            </Text>
          ) : null}
        </PressHighlight>
      </View>

      <View style={styles.actions}>
        <LivePreviewRowAction
          item={item}
          canControl={canControl}
          busy={busy}
          visualState={visualState}
          testIDPrefix={testIDPrefix}
          onPrimaryAction={handlePrimaryAction}
          onDismiss={handleDismiss}
          canDismiss={Boolean(item.artifactVersionId && onDismissArtifact)}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  rowDisabled: {
    opacity: 0.72,
    backgroundColor: theme.colors.surface0,
  },
  main: { flex: 1, minWidth: 0, gap: 2 },
  origin: {
    color: theme.colors.foregroundExtraMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  linkArea: {
    gap: 2,
    borderRadius: theme.borderRadius.sm,
  },
  titleLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    flexShrink: 0,
  },
  dotReady: { backgroundColor: theme.colors.statusSuccess },
  dotBusy: { backgroundColor: theme.colors.accent },
  dotDead: { backgroundColor: theme.colors.statusDanger },
  dotStopped: { backgroundColor: theme.colors.foregroundExtraMuted },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
    flexShrink: 1,
  },
  url: {
    color: theme.colors.accent,
    fontSize: theme.fontSize.sm,
  },
  strikethrough: {
    textDecorationLine: "line-through",
    color: theme.colors.foregroundMuted,
  },
  description: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  statusDead: {
    color: theme.colors.statusDanger,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  statusMuted: {
    color: theme.colors.foregroundExtraMuted,
    fontSize: theme.fontSize.sm,
  },
  actions: {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
  },
  actionButton: { minHeight: 36 },
  spinnerBox: {
    width: 44,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  dismissButton: {
    width: 36,
    height: 36,
    borderRadius: theme.borderRadius.md,
    alignItems: "center",
    justifyContent: "center",
  },
}));
