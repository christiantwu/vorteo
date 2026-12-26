import { useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import { BrushCleaning, X } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { StatusMark } from "@/components/status-mark";
import { ContextMenuItem } from "@/components/ui/context-menu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { FadingSingleLineText } from "@/components/ui/fading-single-line-text";
import { PressHighlight } from "@/components/ui/press-highlight";
import { Tooltip, TooltipContent, TooltipText, TooltipTrigger } from "@/components/ui/tooltip";
import { MoreThreadsLine } from "@/folders-view/list/started-thread-lines";
import { useFolderThreadFoldStore } from "@/folders-view/state/thread-fold-store";
import { useAppSettings } from "@/hooks/use-settings";
import { useActiveWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import { framedHoverSurface, hoverGroup, revealOnGroupHover, rowSurface } from "@/styles/hover";
import type { Theme } from "@/styles/theme";
import { openSystemHelper } from "@/subagents/open-system-helper";
import { subagentRowBucket, subagentRowGroup } from "@/subagents/row-group";
import type { ProviderSubagentRow } from "@/subagents/select";
import {
  clearSystemHelpers,
  systemHelperParentKey,
  SystemHelpersRequest,
  useSystemHelperFoldStore,
  useSystemHelpers,
  useWorkingSystemHelpers,
} from "@/subagents/system-helpers";
import {
  buildSubagentRowDetails,
  buildSubagentRowPresentationData,
} from "@/subagents/track-presentation";
import { CountBadge } from "@/components/ui/count-badge";
import { useVortonTouch, VORTON_INLINE_PILL } from "@/vorton-touch";
import { useIsFoldedAway } from "./disclosure-body";
import { useSidebarRowItems } from "./display-preferences/model";
import { SidebarFoldLine, SidebarLineAction } from "./fold-line";
import { SIDEBAR_ROW_INSET, sidebarIndentStyle } from "./indent";
import { SIDEBAR_OPTIONAL_MARKS_WIDTH, useSidebarWidth } from "./sidebar-width";
import type { ThreadRowDisclosure } from "./thread-outline";
import { useOpenSystemHelperId } from "./use-active-workspace-thread";

/** How many sub-agents a thread's section shows before the rest go behind a line. */
const SHOWN_ROWS = 8;
const ROW_HOVER_GROUP = "sidebar-system-helper";
const STRATA_RAIL_WIDTH = SIDEBAR_ROW_INSET + 10;
const MARK_HIT_SLOP = 12;
const SELECTED = { selected: true } as const;

const ThemedClear = withUnistyles(BrushCleaning);
const ThemedX = withUnistyles(X);
const mutedColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const CLEAR_ICON = <ThemedClear size={14} uniProps={mutedColor} />;

/**
 * "A3" on a thread's row: how many system sub-agents work inside it now, as its Space's row counts
 * them. Pressing it folds the thread's rows out or away where the row can fold.
 */
export function SystemHelpersMark({
  serverId,
  agentId,
  fold,
}: {
  serverId: string;
  agentId: string;
  fold: ThreadRowDisclosure | null;
}) {
  const { t } = useTranslation();
  const count = useWorkingSystemHelpers(serverId, agentId);
  const { activityBadges } = useSidebarRowItems();
  const wide = useSidebarWidth() >= SIDEBAR_OPTIONAL_MARKS_WIDTH;
  const label = t("subagents.providerWorking", { count });
  const foldLabel = fold?.label;
  const hint = useMemo(() => ({ label, description: foldLabel }), [foldLabel, label]);
  if (count === 0 || !activityBadges || !wide) return null;
  const badge = (
    <CountBadge
      label={`A${count}`}
      accessibilityLabel={label}
      hint={hint}
      testID={`sidebar-system-helpers-count-${agentId}`}
    />
  );
  if (!fold) return badge;
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityLabel={`${label}. ${fold.label}`}
      hitSlop={MARK_HIT_SLOP}
      // Keeps the count its own size on touch layouts, centered on the row.
      dataSet={VORTON_INLINE_PILL}
      onPress={fold.onToggle}
      style={styles.countPress}
      highlightStyle={styles.countPressed}
      testID={`sidebar-system-helpers-toggle-${agentId}`}
    >
      {badge}
    </PressHighlight>
  );
}

/** Clear finished and Clear failed in a thread's menu, each while it has something to clear. */
export function ClearSystemHelpersMenuItems({
  serverId,
  agentId,
  surface,
  testID,
}: {
  serverId: string;
  agentId: string;
  surface: "context" | "dropdown";
  testID: string;
}) {
  const { t } = useTranslation();
  const { finishedIds, failedIds } = useSystemHelpers(serverId, agentId);
  const clearFinished = useCallback(
    () => clearSystemHelpers(serverId, agentId, finishedIds),
    [agentId, finishedIds, serverId],
  );
  const clearFailed = useCallback(
    () => clearSystemHelpers(serverId, agentId, failedIds),
    [agentId, failedIds, serverId],
  );
  const Item = surface === "context" ? ContextMenuItem : DropdownMenuItem;
  return (
    <>
      {finishedIds.length > 0 ? (
        <Item leading={CLEAR_ICON} onSelect={clearFinished} testID={testID}>
          {t("subagents.clearFinishedProvider")}
        </Item>
      ) : null}
      {failedIds.length > 0 ? (
        <Item leading={CLEAR_ICON} onSelect={clearFailed} testID={`${testID}-failed`}>
          {t("subagents.clearFailedProvider")}
        </Item>
      ) : null}
    </>
  );
}

function StateCount({ state, count }: { state: "failed" | "running"; count: number }) {
  if (count === 0) return null;
  return (
    <View style={styles.stateCount} testID={`sidebar-system-helpers-${state}`}>
      <StatusMark state={state} surface="surfaceSidebar" />
      <Text style={styles.stateCountText}>{count}</Text>
    </View>
  );
}

/**
 * The system sub-agents of one thread, under its own row: a line that counts them, with Clear
 * finished, over a row for each one. It asks the Host for them only while nothing folds it away.
 */
export function SystemHelpersSection({
  serverId,
  workspaceId,
  agentId,
  indentLevel,
  openByDefault,
  onBeforeNavigate,
}: {
  serverId: string;
  /** The workspace the thread runs in. */
  workspaceId: string;
  agentId: string;
  indentLevel: number;
  /** True where nothing else is folded out under the thread, so the rows need no second press. */
  openByDefault: boolean;
  onBeforeNavigate?: () => void;
}) {
  const { t } = useTranslation();
  const foldedAway = useIsFoldedAway();
  const key = systemHelperParentKey(serverId, agentId);
  const open = useSystemHelperFoldStore((state) => state.opened[key]) ?? openByDefault;
  const setOpened = useSystemHelperFoldStore((state) => state.setOpened);
  const toggle = useCallback(() => setOpened(key, !open), [key, open, setOpened]);
  const helpers = useSystemHelpers(serverId, agentId);
  const { rows, finishedIds, working: listedWorking } = helpers;
  const failed = helpers.failedIds.length;
  // The Host reports how many work before it has listed them.
  const working = Math.max(listedWorking, useWorkingSystemHelpers(serverId, agentId));
  const count = Math.max(rows.length, working);
  const clear = useCallback(
    () => clearSystemHelpers(serverId, agentId, finishedIds),
    [agentId, finishedIds, serverId],
  );
  const marks = useMemo(
    () => (
      <>
        <StateCount state="failed" count={failed} />
        <StateCount state="running" count={working} />
      </>
    ),
    [failed, working],
  );
  const clearButton = useMemo(
    () =>
      finishedIds.length === 0 ? null : (
        <SidebarLineAction
          icon={ThemedClear}
          label={t("subagents.archiveFinishedAction")}
          description={t("subagents.dismissTooltip")}
          onPress={clear}
          testID={`sidebar-system-helpers-clear-${agentId}`}
        />
      ),
    [agentId, clear, finishedIds.length, t],
  );
  const label = t("subagents.providerCount", { count });
  const parts = [label];
  if (failed > 0) parts.push(t("subagents.pillLabelFailed", { count: failed }));
  if (working > 0) parts.push(t("subagents.pillLabelWorking", { count: working }));
  return (
    <>
      {foldedAway ? null : <SystemHelpersRequest serverId={serverId} parentAgentId={agentId} />}
      {count === 0 ? null : (
        <View testID={`sidebar-system-helpers-${agentId}`}>
          <SidebarFoldLine
            label={label}
            accessibilityLabel={parts.join(", ")}
            open={open}
            onToggle={toggle}
            indentLevel={indentLevel}
            testID={`sidebar-system-helpers-line-${agentId}`}
            marks={marks}
            action={clearButton}
          />
          {open ? (
            <SystemHelperRows
              serverId={serverId}
              workspaceId={workspaceId}
              agentId={agentId}
              rows={rows}
              indentLevel={indentLevel + 1}
              onBeforeNavigate={onBeforeNavigate}
            />
          ) : null}
        </View>
      )}
    </>
  );
}

function SystemHelperRows({
  serverId,
  workspaceId,
  agentId,
  rows,
  indentLevel,
  onBeforeNavigate,
}: {
  serverId: string;
  workspaceId: string;
  agentId: string;
  rows: readonly ProviderSubagentRow[];
  indentLevel: number;
  onBeforeNavigate?: () => void;
}) {
  const selection = useActiveWorkspaceSelection();
  const onScreenId = useOpenSystemHelperId(
    { serverId, workspaceId, agentId },
    selection?.serverId === serverId && selection.workspaceId === workspaceId,
  );
  const lineKey = `more:system:${systemHelperParentKey(serverId, agentId)}`;
  const showsAll = useFolderThreadFoldStore((state) => state.groupsShown[lineKey] === true);
  const shown = showsAll ? rows : rows.slice(0, SHOWN_ROWS);
  return (
    <>
      {shown.map((row) => (
        <SystemHelperRow
          key={row.id}
          serverId={serverId}
          row={row}
          onScreen={row.id === onScreenId}
          indentLevel={indentLevel}
          onBeforeNavigate={onBeforeNavigate}
        />
      ))}
      {rows.length > SHOWN_ROWS ? (
        <MoreThreadsLine
          lineKey={lineKey}
          hidden={rows.length - shown.length}
          indentLevel={indentLevel}
        />
      ) : null}
    </>
  );
}

/** One system sub-agent: its state as a mark and its task. The rest is in the hover. */
function SystemHelperRow({
  serverId,
  row,
  onScreen,
  indentLevel,
  onBeforeNavigate,
}: {
  serverId: string;
  row: ProviderSubagentRow;
  onScreen: boolean;
  indentLevel: number;
  onBeforeNavigate?: () => void;
}) {
  const { t } = useTranslation();
  const touch = useVortonTouch();
  const { settings } = useAppSettings();
  const preferences = settings.openInSidePane;
  const { id, parentAgentId } = row;
  const open = useCallback(() => {
    onBeforeNavigate?.();
    openSystemHelper({ serverId, parentAgentId, subagentId: id, preferences });
  }, [id, onBeforeNavigate, parentAgentId, preferences, serverId]);
  const dismiss = useCallback(
    () => clearSystemHelpers(serverId, parentAgentId, [id]),
    [id, parentAgentId, serverId],
  );
  const title = buildSubagentRowPresentationData(row).label || t("common.states.loading");
  const details = buildSubagentRowDetails(t, row);
  const failed = subagentRowGroup(row) === "needsYou";
  const bright = onScreen || failed;
  return (
    <View
      style={[
        styles.row,
        sidebarIndentStyle(indentLevel, 0),
        onScreen ? styles.rowSelected : styles.rowHoverable,
      ]}
    >
      <Tooltip delayDuration={350} enabledOnMobile={false}>
        <TooltipTrigger asChild>
          <PressHighlight
            accessibilityRole="button"
            accessibilityLabel={[title, ...details].join(", ")}
            accessibilityState={onScreen ? SELECTED : undefined}
            onPress={open}
            style={[styles.line, touch && styles.lineTouch]}
            highlightStyle={styles.pressed}
            testID={`sidebar-system-helper-${id}`}
          >
            <View style={styles.markSlot}>
              <StatusMark
                state={subagentRowBucket(row)}
                surface={onScreen ? "surfaceSidebarSelected" : "surfaceSidebar"}
                tone={bright ? "lit" : "calm"}
              />
            </View>
            <FadingSingleLineText
              containerStyle={styles.titleClip}
              style={[styles.title, bright && styles.titleBright]}
            >
              {title}
            </FadingSingleLineText>
          </PressHighlight>
        </TooltipTrigger>
        <TooltipContent side="right" maxWidth={440}>
          <TooltipText label={title} description={details.join("\n")} />
        </TooltipContent>
      </Tooltip>
      {/* Touch layouts always show it, so there only where Clear finished leaves the row. */}
      {row.status === "running" || (touch && !failed) ? null : (
        <View style={styles.dismiss}>
          <SidebarLineAction
            icon={ThemedX}
            label={t("subagents.dismissAction", { label: title })}
            description={t("subagents.dismissTooltip")}
            onPress={dismiss}
            testID={`sidebar-system-helper-dismiss-${id}`}
          />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  countPress: { borderRadius: theme.borderRadius.md, flexShrink: 0 },
  countPressed: { opacity: 0.6 },
  stateCount: { flexDirection: "row", alignItems: "center", gap: 2, flexShrink: 0 },
  stateCountText: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingRight: theme.spacing[2],
    marginBottom: theme.spacing[0.5],
    borderRadius: theme.borderRadius.lg,
    userSelect: "none",
    ...hoverGroup(ROW_HOVER_GROUP),
  },
  rowHoverable: framedHoverSurface(theme.colors.surfaceSidebar, theme.colors.surfaceSidebarHover),
  rowSelected: {
    backgroundColor: theme.colors.surfaceSidebarSelected,
    ...rowSurface(theme.colors.surfaceSidebarSelected),
  },
  line: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minHeight: 28,
    paddingLeft: SIDEBAR_ROW_INSET + (theme.appearance ? 0 : STRATA_RAIL_WIDTH),
    borderRadius: theme.borderRadius.lg,
  },
  lineTouch: { minHeight: 44 },
  pressed: { backgroundColor: theme.colors.surfaceSidebarHover },
  markSlot: { width: 16, alignItems: "center", justifyContent: "center" },
  titleClip: { flex: 1, minWidth: 0 },
  title: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  titleBright: { color: theme.colors.foreground },
  dismiss: revealOnGroupHover(ROW_HOVER_GROUP, { gap: theme.spacing[1] }),
}));
