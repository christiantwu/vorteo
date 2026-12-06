import { ExternalLink, Play, PowerOff, RotateCw, Trash2 } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Text, View, type GestureResponderEvent } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { PressHighlight } from "@/components/ui/press-highlight";
import { Tooltip, TooltipContent, TooltipText, TooltipTrigger } from "@/components/ui/tooltip";
import { useToast } from "@/contexts/toast-context";
import { previewRequestInFlight } from "@/preview-status/use-preview-description";
import { useSessionStore } from "@/stores/session-store";
import type { Theme } from "@/styles/theme";
import { openExternalUrl } from "@/utils/open-external-url";
import { useVortonTouch } from "@/vorton-touch";
import type { LivePreviewRowItem, LivePreviewWorkspaceScript } from "./live-preview-model";

export {
  collectGlobalLivePreviews,
  collectHostLivePreviews,
  collectWorkspaceLivePreviews,
  indexLatestLiveUrlsByLineage,
  liveUrlLineageKey,
  normalizeLiveUrl,
  normalizeOrigin,
  scriptPublicPreviewUrl,
  type HostPreviewEntry,
  type LivePreviewRowItem,
  type LivePreviewWorkspaceScript,
} from "./live-preview-model";

type WorkspaceScript = LivePreviewWorkspaceScript;

const ThemedExternalLink = withUnistyles(ExternalLink);
const ThemedPowerOff = withUnistyles(PowerOff);
const ThemedPlay = withUnistyles(Play);
const ThemedRotateCw = withUnistyles(RotateCw);
const ThemedTrash = withUnistyles(Trash2);
const mutedIcon = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const accentIcon = (theme: Theme) => ({ color: theme.colors.accent });
const dangerIcon = (theme: Theme) => ({ color: theme.colors.statusDanger });
const DISABLED_STATE = { disabled: true };
const ENABLED_STATE = { disabled: false };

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
  const touch = useVortonTouch();
  const sizeStyle = touch ? styles.touchIconButton : styles.iconButton;
  if (!canControl) {
    if (!canDismiss) return null;
    return (
      <Tooltip enabledOnDesktop enabledOnMobile={false}>
        <TooltipTrigger asChild>
          <PressHighlight
            onPress={onDismiss}
            style={[styles.neutralActionButton, sizeStyle]}
            accessibilityRole="button"
            accessibilityLabel={`Remove ${item.title}`}
            testID={`${testIDPrefix}-dismiss-${item.key}`}
          >
            <ThemedTrash size={14} uniProps={mutedIcon} />
          </PressHighlight>
        </TooltipTrigger>
        <TooltipContent side="top" offset={6}>
          <TooltipText label="Remove preview link" description="Unpin this live preview URL" />
        </TooltipContent>
      </Tooltip>
    );
  }
  if (busy) {
    const busyLabel = visualState === "stopping" ? "Shutting down preview…" : "Starting preview…";
    return (
      <Tooltip enabledOnDesktop enabledOnMobile={false}>
        <TooltipTrigger asChild>
          <View
            style={[styles.spinnerBox, sizeStyle]}
            accessibilityLabel={busyLabel}
            testID={`${testIDPrefix}-spinner-${item.key}`}
          >
            <ActivityIndicator size="small" />
          </View>
        </TooltipTrigger>
        <TooltipContent side="top" offset={6}>
          <TooltipText label={busyLabel} />
        </TooltipContent>
      </Tooltip>
    );
  }
  if (visualState === "ready") {
    return (
      <Tooltip enabledOnDesktop enabledOnMobile={false}>
        <TooltipTrigger asChild>
          <PressHighlight
            onPress={onPrimaryAction}
            style={[styles.neutralActionButton, sizeStyle]}
            accessibilityRole="button"
            accessibilityLabel={`Shut down ${item.title}`}
            testID={`${testIDPrefix}-stop-${item.key}`}
          >
            <ThemedPowerOff size={15} uniProps={mutedIcon} />
          </PressHighlight>
        </TooltipTrigger>
        <TooltipContent side="top" offset={6}>
          <TooltipText
            label="Shut down preview"
            description="Stop the preview server to free resources"
          />
        </TooltipContent>
      </Tooltip>
    );
  }
  const isDead = visualState === "dead";
  return (
    <Tooltip enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger asChild>
        <PressHighlight
          onPress={onPrimaryAction}
          style={[isDead ? styles.restartActionButton : styles.startActionButton, sizeStyle]}
          accessibilityRole="button"
          accessibilityLabel={isDead ? `Restart ${item.title}` : `Start ${item.title}`}
          testID={`${testIDPrefix}-start-${item.key}`}
        >
          {isDead ? (
            <ThemedRotateCw size={15} uniProps={dangerIcon} />
          ) : (
            <ThemedPlay size={15} uniProps={accentIcon} />
          )}
        </PressHighlight>
      </TooltipTrigger>
      <TooltipContent side="top" offset={6}>
        <TooltipText
          label={isDead ? "Restart preview" : "Start preview"}
          description={
            isDead ? "Restart the stopped preview server" : "Turn this preview server back on"
          }
        />
      </TooltipContent>
    </Tooltip>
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
  iconButton: {
    width: 32,
    height: 32,
    borderRadius: theme.borderRadius.md,
    alignItems: "center",
    justifyContent: "center",
  },
  touchIconButton: {
    width: 44,
    height: 44,
    borderRadius: theme.borderRadius.md,
    alignItems: "center",
    justifyContent: "center",
  },
  neutralActionButton: {
    borderWidth: 1,
    borderColor: theme.colors.divider,
    backgroundColor: theme.colors.surface2,
  },
  startActionButton: {
    borderWidth: 1,
    borderColor: theme.colors.accent,
    backgroundColor: theme.colors.accentSubtle,
  },
  restartActionButton: {
    borderWidth: 1,
    borderColor: theme.colors.statusDanger,
    backgroundColor: theme.colors.surface1,
  },
  spinnerBox: {
    alignItems: "center",
    justifyContent: "center",
  },
}));
