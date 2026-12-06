import type { PreviewGallery } from "@getpaseo/protocol/previews";
import { LayoutGrid, Rows2, Search, Trash2, X } from "lucide-react-native";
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
import { EditingTextInput } from "@/components/ui/text-input";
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

type ArtifactViewMode = "cards" | "grid";

const HEADING_ICON = <TaskCardIcon kind="previews" />;
const ThemedClose = withUnistyles(X);
const ThemedSearch = withUnistyles(Search);
const ThemedLayoutGrid = withUnistyles(LayoutGrid);
const ThemedRows2 = withUnistyles(Rows2);
const ThemedTrash = withUnistyles(Trash2);
const ThemedTextInput = withUnistyles(EditingTextInput, (theme) => ({
  placeholderTextColor: theme.colors.foregroundExtraMuted,
  selectionColor: theme.colors.accent,
}));
const mutedIcon = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const fgIcon = (theme: Theme) => ({ color: theme.colors.foreground });
const EMPTY_GALLERY: PreviewGallery = { revision: 0, versions: [], variantSets: [] };

const SCOPE_OPTIONS = [
  { value: "thread" as const, label: "Thread", testID: "previews-scope-thread" },
  { value: "all" as const, label: "Workspace", testID: "previews-scope-all" },
];
const SORT_OPTIONS = [
  { value: "newest" as const, label: "Newest", testID: "previews-sort-newest" },
  { value: "rating" as const, label: "Rated", testID: "previews-sort-rating" },
];

function matchesFilter(query: string, fields: readonly (string | null | undefined)[]): boolean {
  if (!query) return true;
  return fields.some((field) => field?.toLowerCase().includes(query));
}

function filterLineages(lineages: readonly PreviewLineage[], rawQuery: string): PreviewLineage[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [...lineages];
  return lineages.filter((item) =>
    matchesFilter(query, [
      item.newest.title,
      item.newest.description,
      item.newest.note,
      item.newest.lineage,
      item.newest.kind,
      item.newest.agentTitle,
    ]),
  );
}

function filterLiveRows(
  rows: readonly LivePreviewRowItem[],
  rawQuery: string,
): LivePreviewRowItem[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [...rows];
  return rows.filter((row) => matchesFilter(query, [row.title, row.description, row.url]));
}

/**
 * Artifacts card (formerly Previews): pins a single sticky filter/view control bar above the
 * scrollable body, showing live preview rows with instant-spinner controls followed by
 * standalone artifacts (decks, images, web builds, PDFs) with 5-star ratings.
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
  const [viewMode, setViewMode] = useState<ArtifactViewMode>("cards");
  const [filterQuery, setFilterQuery] = useState("");
  const [filterResetKey, setFilterResetKey] = useState(0);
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
  const sortedLineages = useMemo(
    () => sortLineages(groupByLineage(inScope), sort),
    [inScope, sort],
  );
  const visibleLineages = useMemo(
    () => filterLineages(sortedLineages, filterQuery),
    [filterQuery, sortedLineages],
  );
  const visibleLiveRows = useMemo(
    () => filterLiveRows(liveRows, filterQuery),
    [filterQuery, liveRows],
  );
  const zoomed =
    sortedLineages.find((item) => item.lineage === zoomLineage) ??
    groupByLineage(nonUrlVersions).find((item) => item.lineage === zoomLineage);
  const closeZoom = useCallback(() => setZoomLineage(null), []);
  const clearFilter = useCallback(() => {
    setFilterQuery("");
    setFilterResetKey((n) => n + 1);
  }, []);

  const totalCount = liveRows.length + sortedLineages.length;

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

  // Pinned inside TaskCard's fixed header so the toolbar stays on top while scrolling artifacts.
  const pinnedToolbar = useMemo(() => {
    if (!expanded) return null;
    return (
      <ArtifactsToolbar
        filterQuery={filterQuery}
        filterResetKey={filterResetKey}
        onFilterChange={setFilterQuery}
        onClearFilter={clearFilter}
        hasArtifacts={nonUrlVersions.length > 0}
        scope={scope}
        onScopeChange={setScope}
        sort={sort}
        onSortChange={setSort}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        showClear={artifactsV2 && sortedLineages.length > 0}
        confirmingClear={confirmClear}
        clearDisabled={!actions.canAct || actions.pending}
        onOpenConfirmClear={openConfirmClear}
        onCancelConfirmClear={closeConfirmClear}
        onConfirmClear={handleClearAll}
      />
    );
  }, [
    actions.canAct,
    actions.pending,
    artifactsV2,
    clearFilter,
    closeConfirmClear,
    confirmClear,
    expanded,
    filterQuery,
    filterResetKey,
    handleClearAll,
    nonUrlVersions.length,
    openConfirmClear,
    scope,
    sort,
    sortedLineages.length,
    viewMode,
  ]);

  const hasFilter = filterQuery.trim().length > 0;
  const nothingMatched = hasFilter && visibleLiveRows.length === 0 && visibleLineages.length === 0;

  return (
    <TaskCard flushBody testID="previews-card" bodyVisible={expanded} notice={pinnedToolbar}>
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
          {visibleLiveRows.length > 0 ? (
            <View
              style={[styles.liveSection, taskCardStyles.proseInset]}
              testID="artifacts-live-previews"
            >
              <Text style={styles.sectionLabel}>Live previews</Text>
              <View style={styles.liveList}>
                {visibleLiveRows.map((row) => (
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

          {nothingMatched ? (
            <View style={[styles.emptyRow, taskCardStyles.proseInset]}>
              <Text style={styles.empty}>{`No artifacts match "${filterQuery.trim()}".`}</Text>
              <Button variant="ghost" size="sm" onPress={clearFilter}>
                Clear filter
              </Button>
            </View>
          ) : null}

          {nonUrlVersions.length > 0 && !nothingMatched ? (
            <ArtifactsGridSection
              lineages={visibleLineages}
              hasFilter={hasFilter}
              httpBase={httpBase}
              showAgent={scope === "all"}
              artifactsV2={artifactsV2}
              viewMode={viewMode}
              actions={actions}
              onOpen={setZoomLineage}
            />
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

function ArtifactsGridSection({
  lineages,
  hasFilter,
  httpBase,
  showAgent,
  artifactsV2,
  viewMode,
  actions,
  onOpen,
}: {
  lineages: readonly PreviewLineage[];
  hasFilter: boolean;
  httpBase: string | null;
  showAgent: boolean;
  artifactsV2: boolean;
  viewMode: ArtifactViewMode;
  actions: PreviewsActions;
  onOpen: (lineage: string) => void;
}) {
  if (lineages.length === 0) {
    if (hasFilter) return null;
    return (
      <Text style={[styles.empty, taskCardStyles.proseInset]}>
        This thread has no artifacts. Switch to Workspace to see the rest.
      </Text>
    );
  }
  return (
    <View
      style={[
        viewMode === "grid" ? styles.gridCompact : styles.gridCards,
        taskCardStyles.proseInset,
      ]}
      testID={`artifacts-list-${viewMode}`}
    >
      {lineages.map((lineage) => (
        <ArtifactTile
          key={lineage.lineage}
          lineage={lineage}
          httpBase={httpBase}
          showAgent={showAgent}
          artifactsV2={artifactsV2}
          compact={viewMode === "grid"}
          actions={actions}
          onOpen={onOpen}
        />
      ))}
    </View>
  );
}

function ArtifactsToolbar({
  filterQuery,
  filterResetKey,
  onFilterChange,
  onClearFilter,
  hasArtifacts,
  scope,
  onScopeChange,
  sort,
  onSortChange,
  viewMode,
  onViewModeChange,
  showClear,
  confirmingClear,
  clearDisabled,
  onOpenConfirmClear,
  onCancelConfirmClear,
  onConfirmClear,
}: {
  filterQuery: string;
  filterResetKey: number;
  onFilterChange: (value: string) => void;
  onClearFilter: () => void;
  hasArtifacts: boolean;
  scope: PreviewScope;
  onScopeChange: (value: PreviewScope) => void;
  sort: PreviewSort;
  onSortChange: (value: PreviewSort) => void;
  viewMode: ArtifactViewMode;
  onViewModeChange: (value: ArtifactViewMode) => void;
  showClear: boolean;
  confirmingClear: boolean;
  clearDisabled: boolean;
  onOpenConfirmClear: () => void;
  onCancelConfirmClear: () => void;
  onConfirmClear: () => void;
}) {
  return (
    <View style={[styles.toolbar, taskCardStyles.proseInset]} testID="artifacts-toolbar">
      <View style={styles.filterBox}>
        <ThemedSearch size={13} uniProps={mutedIcon} />
        <ThemedTextInput
          key={filterResetKey}
          initialValue={filterQuery}
          onChangeText={onFilterChange}
          placeholder="Filter…"
          accessibilityLabel="Filter artifacts"
          autoCapitalize="none"
          autoCorrect={false}
          style={styles.filterInput}
          testID="artifacts-filter-input"
        />
        {filterQuery.length > 0 ? (
          <PressHighlight
            onPress={onClearFilter}
            style={styles.filterClear}
            accessibilityRole="button"
            accessibilityLabel="Clear filter"
            testID="artifacts-filter-clear"
          >
            <ThemedClose size={12} uniProps={mutedIcon} />
          </PressHighlight>
        ) : null}
      </View>

      {hasArtifacts ? (
        <View style={styles.toolbarGroup}>
          <CompactPillSwitch
            options={SCOPE_OPTIONS}
            value={scope}
            onValueChange={onScopeChange}
            accessibilityLabel="Artifact scope"
            testID="previews-scope"
          />
          <CompactPillSwitch
            options={SORT_OPTIONS}
            value={sort}
            onValueChange={onSortChange}
            accessibilityLabel="Sort artifacts"
            testID="previews-sort"
          />
          <ViewModeToggle value={viewMode} onChange={onViewModeChange} />
          {showClear ? (
            <ClearArtifactsControl
              scope={scope}
              confirming={confirmingClear}
              disabled={clearDisabled}
              onOpenConfirm={onOpenConfirmClear}
              onCancelConfirm={onCancelConfirmClear}
              onConfirm={onConfirmClear}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function ViewModeToggle({
  value,
  onChange,
}: {
  value: ArtifactViewMode;
  onChange: (next: ArtifactViewMode) => void;
}) {
  const selectGrid = useCallback(() => onChange("grid"), [onChange]);
  const selectCards = useCallback(() => onChange("cards"), [onChange]);
  const gridState = useMemo(() => ({ selected: value === "grid" }), [value]);
  const cardsState = useMemo(() => ({ selected: value === "cards" }), [value]);
  return (
    <View
      style={styles.pillTrack}
      accessibilityRole="radiogroup"
      accessibilityLabel="Artifacts layout"
      testID="artifacts-view-toggle"
    >
      <PressHighlight
        onPress={selectGrid}
        accessibilityRole="radio"
        accessibilityState={gridState}
        accessibilityLabel="Small thumbnails"
        style={value === "grid" ? styles.iconPillSelected : styles.iconPill}
        testID="artifacts-view-grid"
      >
        <ThemedLayoutGrid size={13} uniProps={value === "grid" ? fgIcon : mutedIcon} />
      </PressHighlight>
      <PressHighlight
        onPress={selectCards}
        accessibilityRole="radio"
        accessibilityState={cardsState}
        accessibilityLabel="Full-width cards"
        style={value === "cards" ? styles.iconPillSelected : styles.iconPill}
        testID="artifacts-view-cards"
      >
        <ThemedRows2 size={13} uniProps={value === "cards" ? fgIcon : mutedIcon} />
      </PressHighlight>
    </View>
  );
}

interface PillOption<T extends string> {
  value: T;
  label: string;
  testID: string;
}

function CompactPillItem<T extends string>({
  option,
  selected,
  onSelect,
}: {
  option: PillOption<T>;
  selected: boolean;
  onSelect: (value: T) => void;
}) {
  const press = useCallback(() => onSelect(option.value), [onSelect, option.value]);
  const state = useMemo(() => ({ selected }), [selected]);
  return (
    <PressHighlight
      onPress={press}
      accessibilityRole="radio"
      accessibilityState={state}
      accessibilityLabel={option.label}
      style={selected ? styles.pillSelected : styles.pill}
      testID={option.testID}
    >
      <Text style={selected ? styles.pillLabelSelected : styles.pillLabel} numberOfLines={1}>
        {option.label}
      </Text>
    </PressHighlight>
  );
}

function CompactPillSwitch<T extends string>({
  options,
  value,
  onValueChange,
  accessibilityLabel,
  testID,
}: {
  options: readonly PillOption<T>[];
  value: T;
  onValueChange: (value: T) => void;
  accessibilityLabel: string;
  testID: string;
}) {
  return (
    <View
      style={styles.pillTrack}
      accessibilityRole="radiogroup"
      accessibilityLabel={accessibilityLabel}
      testID={testID}
    >
      {options.map((option) => (
        <CompactPillItem
          key={option.value}
          option={option}
          selected={option.value === value}
          onSelect={onValueChange}
        />
      ))}
    </View>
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
      <PressHighlight
        onPress={onOpenConfirm}
        disabled={disabled}
        style={styles.clearIconButton}
        accessibilityRole="button"
        accessibilityLabel={
          scope === "all" ? "Clear workspace artifacts" : "Clear thread artifacts"
        }
        testID="artifacts-clear"
      >
        <ThemedTrash size={14} uniProps={mutedIcon} />
      </PressHighlight>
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
  compact,
  actions,
  onOpen,
}: {
  lineage: PreviewLineage;
  httpBase: string | null;
  showAgent: boolean;
  artifactsV2: boolean;
  compact: boolean;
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
    <View
      style={compact ? styles.tileCompact : styles.tileFull}
      testID={`preview-tile-${lineage.lineage}`}
    >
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
        style={compact ? styles.tileButtonCompact : styles.tileButton}
      >
        <Text style={compact ? styles.titleCompact : styles.title} numberOfLines={compact ? 1 : 2}>
          {version.title}
        </Text>
        {!compact && version.description ? (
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
  body: { gap: theme.spacing[3], paddingTop: theme.spacing[1], paddingBottom: theme.spacing[2] },
  toolbar: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[1.5],
    paddingTop: theme.spacing[0.5],
    paddingBottom: theme.spacing[1.5],
  },
  filterBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    flexGrow: 1,
    flexBasis: 112,
    minWidth: 96,
    height: 28,
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
    borderWidth: 1,
    borderColor: theme.colors.divider,
  },
  filterInput: {
    flex: 1,
    minWidth: 0,
    height: 26,
    paddingVertical: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  filterClear: {
    width: 18,
    height: 18,
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  toolbarGroup: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[1.5],
  },
  pillTrack: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.divider,
    padding: 2,
    gap: 2,
  },
  pill: {
    height: 22,
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  pillSelected: {
    height: 22,
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.sm,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface0,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  iconPill: {
    width: 26,
    height: 22,
    borderRadius: theme.borderRadius.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  iconPillSelected: {
    width: 26,
    height: 22,
    borderRadius: theme.borderRadius.sm,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface0,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  pillLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  pillLabelSelected: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  clearIconButton: {
    width: 28,
    height: 28,
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.divider,
    backgroundColor: theme.colors.surface2,
    alignItems: "center",
    justifyContent: "center",
  },
  clearConfirm: { flexDirection: "row", alignItems: "center", gap: theme.spacing[1] },
  liveSection: { gap: theme.spacing[1.5] },
  sectionLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
    textTransform: "uppercase",
    letterSpacing: 0.4,
  },
  liveList: { gap: theme.spacing[1.5] },
  gridCards: { flexDirection: "column", gap: theme.spacing[3] },
  gridCompact: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
  tileFull: {
    width: "100%",
    gap: theme.spacing[1],
    ...hoverGroup(PREVIEW_TILE_HOVER_GROUP),
  },
  tileCompact: {
    flexGrow: 1,
    flexBasis: 136,
    minWidth: 124,
    maxWidth: 196,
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
  tileButtonCompact: { gap: 2, minHeight: 36, borderRadius: theme.borderRadius.md },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  titleCompact: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  meta: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  empty: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  emptyRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
}));
