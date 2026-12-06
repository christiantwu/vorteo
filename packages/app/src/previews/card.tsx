import type { PreviewGallery } from "@getpaseo/protocol/previews";
import { Trash2, X } from "lucide-react-native";
import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { CardDisclosure } from "@/agent-stream/card-disclosure";
import { TaskCard, TaskCardHeader } from "@/agent-stream/task-card";
import { TaskCardIcon } from "@/agent-stream/task-card-icon";
import { taskCardStyles } from "@/agent-stream/task-card-styles";
import { useCardDisclosure } from "@/agent-stream/use-card-disclosure";
import { Button } from "@/components/ui/button";
import { CountBadge } from "@/components/ui/count-badge";
import { PressHighlight } from "@/components/ui/press-highlight";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useSessionStore } from "@/stores/session-store";
import { CAN_HOVER, hoverGroup, revealOnGroupHover } from "@/styles/hover";
import type { Theme } from "@/styles/theme";
import { formatTimeAgo } from "@/utils/time";
import {
  collectWorkspaceLivePreviews,
  LivePreviewRow,
  type LivePreviewRowItem,
} from "./live-preview-rows";
import {
  groupByLineage,
  scopeVersions,
  sortLineages,
  type PreviewLineage,
  type PreviewScope,
  type PreviewSort,
} from "./model";
import { PreviewThumb } from "./parts";
import { PREVIEW_TILE_HOVER_GROUP, TileRating } from "./tile-rating";
import {
  useArtifactsV2Supported,
  usePreviewsActions,
  usePreviewsGallery,
  usePreviewsHttpBase,
  usePreviewsSupported,
  type PreviewsActions,
} from "./use-previews";
import { PreviewZoom } from "./zoom";

const HEADING_ICON = <TaskCardIcon kind="previews" />;
const ThemedClose = withUnistyles(X);
const mutedIcon = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const EMPTY_GALLERY: PreviewGallery = { revision: 0, versions: [], variantSets: [] };

const SCOPE_OPTIONS = [
  { value: "thread" as const, label: "This thread", testID: "previews-scope-thread" },
  { value: "all" as const, label: "This workspace", testID: "previews-scope-all" },
];
const SORT_OPTIONS = [
  { value: "newest" as const, label: "Newest", testID: "previews-sort-newest" },
  { value: "rating" as const, label: "Rating", testID: "previews-sort-rating" },
];

/**
 * Artifacts card (formerly Previews): pins active and stopped live preview links at the top
 * with instant-spinner controls, followed by standalone artifacts (decks, images, web builds,
 * PDFs) with 5-star ratings and quick clearing controls.
 */
export function PreviewsCard({ serverId, agentId }: { serverId: string; agentId: string }) {
  const supported = usePreviewsSupported(serverId);
  const gallery = usePreviewsGallery(serverId, agentId, supported).data;
  const workspace = useSessionStore((state) => {
    const session = state.sessions[serverId];
    const agent = session?.agentDetails.get(agentId) ?? session?.agents.get(agentId);
    return agent?.workspaceId ? session?.workspaces.get(agent.workspaceId) : undefined;
  });
  const urlVersions = useMemo(
    () => (gallery?.versions ?? []).filter((version) => version.kind === "url"),
    [gallery?.versions],
  );
  const liveRows = useMemo(
    () => collectWorkspaceLivePreviews({ serverId, workspace, urlVersions }),
    [serverId, urlVersions, workspace],
  );
  const artifactVersions = useMemo(
    () => (gallery?.versions ?? []).filter((version) => version.kind !== "url"),
    [gallery?.versions],
  );
  if (
    (!supported && liveRows.length === 0) ||
    (liveRows.length === 0 && artifactVersions.length === 0)
  ) {
    return null;
  }
  return (
    <ArtifactsContent
      serverId={serverId}
      agentId={agentId}
      gallery={gallery ?? EMPTY_GALLERY}
      liveRows={liveRows}
    />
  );
}

function ArtifactsContent({
  serverId,
  agentId,
  gallery,
  liveRows,
}: {
  serverId: string;
  agentId: string;
  gallery: PreviewGallery;
  liveRows: readonly LivePreviewRowItem[];
}) {
  const [expanded, setExpanded] = useCardDisclosure("previews");
  const toggle = useCallback(() => setExpanded((value) => !value), [setExpanded]);
  const [scope, setScope] = useState<PreviewScope>("thread");
  const [sort, setSort] = useState<PreviewSort>("newest");
  const [zoomLineage, setZoomLineage] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const httpBase = usePreviewsHttpBase(serverId);
  const actions = usePreviewsActions(serverId, agentId, httpBase);
  const artifactsV2 = useArtifactsV2Supported(serverId);

  const nonUrlVersions = useMemo(
    () => gallery.versions.filter((version) => version.kind !== "url"),
    [gallery.versions],
  );
  const inScope = useMemo(
    () => scopeVersions(nonUrlVersions, scope, agentId),
    [agentId, nonUrlVersions, scope],
  );
  const lineages = useMemo(() => sortLineages(groupByLineage(inScope), sort), [inScope, sort]);
  const zoomed =
    lineages.find((item) => item.lineage === zoomLineage) ??
    groupByLineage(nonUrlVersions).find((item) => item.lineage === zoomLineage);
  const closeZoom = useCallback(() => setZoomLineage(null), []);

  const totalCount = liveRows.length + lineages.length;

  const handleDismissLiveArtifact = useCallback(
    (versionId: string, lineage?: string) => {
      if (artifactsV2 && lineage) {
        actions.act({ kind: "removeLineage", lineage });
      } else {
        actions.act({ kind: "remove", versionId });
      }
    },
    [actions, artifactsV2],
  );

  const openConfirmClear = useCallback(() => setConfirmClear(true), []);
  const closeConfirmClear = useCallback(() => setConfirmClear(false), []);
  const handleClearAll = useCallback(() => {
    setConfirmClear(false);
    actions.act({
      kind: "clear",
      scope: scope === "all" ? "workspace" : "thread",
      includeLiveUrls: false,
    });
  }, [actions, scope]);

  const badge = useMemo(
    () => (
      <CountBadge
        count={totalCount}
        label={String(totalCount)}
        accessibilityLabel={`${totalCount} ${totalCount === 1 ? "artifact" : "artifacts"}`}
        testID="previews-count"
      />
    ),
    [totalCount],
  );

  return (
    <TaskCard flushBody testID="previews-card" bodyVisible={expanded}>
      <TaskCardHeader>
        <CardDisclosure
          icon={HEADING_ICON}
          title="Artifacts"
          expanded={expanded}
          onPress={toggle}
          count={badge}
          testID="previews-toggle"
        />
      </TaskCardHeader>
      {expanded ? (
        <View style={styles.body}>
          {liveRows.length > 0 ? (
            <View
              style={[styles.liveSection, taskCardStyles.proseInset]}
              testID="artifacts-live-previews"
            >
              <Text style={styles.sectionLabel}>Live previews</Text>
              <View style={styles.liveList}>
                {liveRows.map((row) => (
                  <LivePreviewRow
                    key={row.key}
                    item={row}
                    onDismissArtifact={handleDismissLiveArtifact}
                    testIDPrefix="artifact-live-preview"
                  />
                ))}
              </View>
            </View>
          ) : null}

          {nonUrlVersions.length > 0 ? (
            <>
              <View style={[styles.controls, taskCardStyles.proseInset]}>
                <SegmentedControl
                  options={SCOPE_OPTIONS}
                  value={scope}
                  onValueChange={setScope}
                  testID="previews-scope"
                />
                <SegmentedControl
                  options={SORT_OPTIONS}
                  value={sort}
                  onValueChange={setSort}
                  testID="previews-sort"
                />
                {artifactsV2 && lineages.length > 0 ? (
                  <ClearArtifactsControl
                    scope={scope}
                    confirming={confirmClear}
                    disabled={!actions.canAct || actions.pending}
                    onOpenConfirm={openConfirmClear}
                    onCancelConfirm={closeConfirmClear}
                    onConfirm={handleClearAll}
                  />
                ) : null}
              </View>

              {lineages.length === 0 ? (
                <Text style={[styles.empty, taskCardStyles.proseInset]}>
                  This thread has no artifacts. Switch to This workspace to see the rest.
                </Text>
              ) : (
                <View style={[styles.grid, taskCardStyles.proseInset]}>
                  {lineages.map((lineage) => (
                    <ArtifactTile
                      key={lineage.lineage}
                      lineage={lineage}
                      httpBase={httpBase}
                      showAgent={scope === "all"}
                      artifactsV2={artifactsV2}
                      actions={actions}
                      onOpen={setZoomLineage}
                    />
                  ))}
                </View>
              )}
            </>
          ) : null}

          {httpBase || nonUrlVersions.length === 0 ? null : (
            <Text style={[styles.empty, taskCardStyles.proseInset]}>
              Thumbnails and the artifact viewer need a direct connection to this host. This
              connection goes through a relay or a local socket.
            </Text>
          )}
        </View>
      ) : null}
      {zoomed ? (
        <PreviewZoom
          serverId={serverId}
          lineage={zoomed}
          httpBase={httpBase}
          actions={actions}
          onClose={closeZoom}
        />
      ) : null}
    </TaskCard>
  );
}

function ClearArtifactsControl({
  scope,
  confirming,
  disabled,
  onOpenConfirm,
  onCancelConfirm,
  onConfirm,
}: {
  scope: PreviewScope;
  confirming: boolean;
  disabled: boolean;
  onOpenConfirm: () => void;
  onCancelConfirm: () => void;
  onConfirm: () => void;
}) {
  if (!confirming) {
    return (
      <Button
        variant="ghost"
        size="sm"
        leftIcon={Trash2}
        disabled={disabled}
        onPress={onOpenConfirm}
        testID="artifacts-clear"
      >
        Clear
      </Button>
    );
  }
  return (
    <View style={styles.clearConfirm}>
      <Button
        variant="destructive"
        size="sm"
        disabled={disabled}
        onPress={onConfirm}
        testID="artifacts-clear-confirm"
      >
        {scope === "all" ? "Clear workspace" : "Clear thread"}
      </Button>
      <Button variant="ghost" size="sm" onPress={onCancelConfirm} testID="artifacts-clear-cancel">
        Cancel
      </Button>
    </View>
  );
}

function ArtifactTile({
  lineage,
  httpBase,
  showAgent,
  artifactsV2,
  actions,
  onOpen,
}: {
  lineage: PreviewLineage;
  httpBase: string | null;
  showAgent: boolean;
  artifactsV2: boolean;
  actions: PreviewsActions;
  onOpen: (lineage: string) => void;
}) {
  const version = lineage.newest;
  const open = useCallback(() => onOpen(lineage.lineage), [lineage.lineage, onOpen]);
  const rate = useCallback(
    (rating: number | null) => actions.act({ kind: "rate", versionId: version.id, rating }),
    [actions, version.id],
  );
  const dismiss = useCallback(() => {
    if (artifactsV2) {
      actions.act({ kind: "removeLineage", lineage: lineage.lineage });
    } else {
      actions.act({ kind: "remove", versionId: version.id });
    }
  }, [actions, artifactsV2, lineage.lineage, version.id]);
  const count = lineage.versions.length;
  const meta = [
    `v${version.number}`,
    count > 1 ? `${count} versions` : null,
    formatTimeAgo(new Date(version.createdAt)),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <View style={styles.tile} testID={`preview-tile-${lineage.lineage}`}>
      <View style={styles.thumbArea}>
        <PressHighlight
          onPress={open}
          accessibilityRole="button"
          accessibilityLabel={`Open ${version.title}`}
          style={styles.thumbButton}
        >
          <PreviewThumb version={version} httpBase={httpBase} />
        </PressHighlight>
        <PressHighlight
          onPress={dismiss}
          disabled={!actions.canAct || actions.pending}
          style={CAN_HOVER ? styles.dismissOnHover : styles.dismissAlways}
          accessibilityRole="button"
          accessibilityLabel={`Dismiss ${version.title}`}
          testID={`artifact-dismiss-${lineage.lineage}`}
        >
          <ThemedClose size={14} uniProps={mutedIcon} />
        </PressHighlight>
        {/* A sibling of the thumbnail button, not a child, so rating never opens the artifact. */}
        <TileRating
          rating={version.rating}
          disabled={!actions.canAct}
          onRate={rate}
          testID={`preview-rating-${lineage.lineage}`}
        />
      </View>
      <PressHighlight
        onPress={open}
        accessibilityRole="button"
        accessibilityLabel={`Open ${version.title}`}
        style={styles.tileButton}
      >
        <Text style={styles.title} numberOfLines={2}>
          {version.title}
        </Text>
        {version.description ? (
          <Text style={styles.meta} numberOfLines={1}>
            {version.description}
          </Text>
        ) : null}
        <Text style={styles.meta} numberOfLines={1}>
          {meta}
        </Text>
        {showAgent && version.agentTitle ? (
          <Text style={styles.meta} numberOfLines={1}>
            {version.agentTitle}
          </Text>
        ) : null}
      </PressHighlight>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.spacing[3], paddingBottom: theme.spacing[2] },
  liveSection: { gap: theme.spacing[1.5] },
  sectionLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
    textTransform: "uppercase",
    letterSpacing: 0.4,
  },
  liveList: { gap: theme.spacing[1.5] },
  controls: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: theme.spacing[2] },
  clearConfirm: { flexDirection: "row", alignItems: "center", gap: theme.spacing[1] },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[3] },
  // Wide enough for five stars over the thumbnail; tiles wrap to one per row on phones.
  tile: {
    flexGrow: 1,
    flexBasis: 228,
    minWidth: 228,
    maxWidth: 320,
    gap: theme.spacing[1],
    ...hoverGroup(PREVIEW_TILE_HOVER_GROUP),
  },
  thumbArea: { position: "relative" },
  thumbButton: { borderRadius: theme.borderRadius.md },
  dismissOnHover: {
    position: "absolute",
    right: theme.spacing[1],
    top: theme.spacing[1],
    width: 28,
    height: 28,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface0,
    borderWidth: 1,
    borderColor: theme.colors.border,
    alignItems: "center",
    justifyContent: "center",
    ...theme.shadow.sm,
    ...revealOnGroupHover(PREVIEW_TILE_HOVER_GROUP),
  },
  dismissAlways: {
    position: "absolute",
    right: theme.spacing[1],
    top: theme.spacing[1],
    width: 36,
    height: 36,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface0,
    borderWidth: 1,
    borderColor: theme.colors.border,
    alignItems: "center",
    justifyContent: "center",
    ...theme.shadow.sm,
  },
  tileButton: { gap: theme.spacing[0.5], minHeight: 44, borderRadius: theme.borderRadius.md },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  meta: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  empty: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
