import { router, usePathname } from "expo-router";
import {
  CalendarClock,
  ChartGantt,
  Globe,
  History,
  LayoutDashboard,
  MessageCircleCheck,
  MessageCircleQuestion,
  Pin,
  Workflow,
  type LucideIcon,
} from "lucide-react-native";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Text, View, type LayoutChangeEvent } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  SIDEBAR_TOUCH_CONTROL_HEIGHT,
  useIsDockedChrome,
  useIsHairlineAffordance,
  useThemeDimension,
} from "@/appearance/shape";
import { useBuildQueueLink } from "@/build-queue/sidebar-row";
import { PressHighlight } from "@/components/ui/press-highlight";
import type { StatusBadgeVariant } from "@/components/ui/status-badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { isWeb } from "@/constants/platform";
import { useGraphsLink } from "@/graph-flows/sidebar-row";
import { builtinSidebarNavLabelKey } from "@/sidebar-nav/model";
import { followRowSurface, hoverStyle, rowSurface } from "@/styles/hover";
import type { Theme } from "@/styles/theme";
import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";
import { panelSpacingForWidth } from "@/styles/use-panel-spacing";
import { buildSchedulesRoute, buildSessionsRoute } from "@/utils/host-routes";
import { useVortonTouch, VORTON_INLINE_PILL } from "@/vorton-touch";
import { sidebarContainerRowStyles } from "./container-row";
import {
  GLOBAL_CARD_KINDS,
  expandGlobalCard,
  openGlobalCardModal,
  useGlobalCardStates,
  useGlobalCardsPresence,
  type GlobalCardKind,
} from "./global-card-shell";
import { SIDEBAR_UNIFIED_ICON_STROKE } from "./icon-metrics";
import { reportSidebarStickyShortcutsLead, useSidebarScrollTop } from "./list-reach";
import { QuestionsBubbleIcon } from "./questions-bubble-icon";
import { useSidebarPageRows, type SidebarPageId } from "./sidebar-nav-rows";
import { useSidebarWidth } from "./sidebar-width";
import {
  MIN_DESKTOP_BUTTON_SIZE,
  resolveStickyShortcutButtonMetrics,
  selectVisibleStickyShortcuts,
  type StickyShortcutButtonMetrics as ButtonMetrics,
  type StickyShortcutId,
} from "./sticky-shortcuts-model";

const PAGE_ICONS: Record<SidebarPageId, LucideIcon> = {
  dashboard: LayoutDashboard,
  history: History,
  schedules: CalendarClock,
};
const SECTION_ICONS: Partial<Record<GlobalCardKind, LucideIcon>> = {
  globalPinned: Pin,
  globalPreviews: Globe,
  globalQuestions: MessageCircleQuestion,
};
const GRAPHS_ICON = Workflow;
const BUILD_QUEUE_ICON = ChartGantt;
const ThemedQuestionsBubble = withUnistyles(QuestionsBubbleIcon);
const THEMED_ICONS = new Map(
  [
    ...Object.values(PAGE_ICONS),
    GRAPHS_ICON,
    BUILD_QUEUE_ICON,
    MessageCircleCheck,
    ...Object.values(SECTION_ICONS),
  ].map((icon) => [icon, withUnistyles(icon)] as const),
);
const SELECTED = { selected: true } as const;
const bubbleMutedColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const mutedColor = (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
  strokeWidth: theme.docked ? undefined : SIDEBAR_UNIFIED_ICON_STROKE,
});
const selectedColor = (theme: Theme) => ({
  color: theme.colors.foreground,
  strokeWidth: theme.docked ? undefined : SIDEBAR_UNIFIED_ICON_STROKE,
});

function ShortcutButton({
  icon,
  customIcon,
  customIconSize,
  label,
  selected = false,
  state = null,
  hidden = false,
  onPress,
  metrics,
  testID,
}: {
  icon: LucideIcon;
  /** Optional custom icon element replacing the Lucide icon (e.g. Questions count bubble). */
  customIcon?: ReactNode;
  customIconSize?: number;
  label: string;
  selected?: boolean;
  state?: StatusBadgeVariant | null;
  hidden?: boolean;
  onPress: () => void;
  metrics: ButtonMetrics;
  testID: string;
}) {
  const sizeStyle = useMemo(
    () =>
      inlineUnistylesStyle({
        width: metrics.size,
        height: metrics.size,
        borderRadius: metrics.radius,
      }),
    [metrics.radius, metrics.size],
  );
  const resolvedIconSize = customIconSize ?? metrics.iconSize;
  const iconBoxStyle = useMemo(
    () => inlineUnistylesStyle({ width: resolvedIconSize, height: resolvedIconSize }),
    [resolvedIconSize],
  );
  const buttonStyle = useMemo(
    () => [
      styles.button,
      sizeStyle,
      metrics.hairline && styles.buttonHairline,
      selected ? styles.buttonSelected : styles.buttonIdle,
    ],
    [metrics.hairline, selected, sizeStyle],
  );
  // On web the glyph strokes with the button's CSS color, which brightens on hover.
  const docked = useIsDockedChrome();
  const touch = useVortonTouch();
  const Icon = icon;
  const Themed = THEMED_ICONS.get(icon);
  const glyph =
    customIcon ??
    (isWeb || !Themed ? (
      <Icon
        size={metrics.iconSize}
        strokeWidth={docked ? undefined : SIDEBAR_UNIFIED_ICON_STROKE}
        color="currentColor"
      />
    ) : (
      <Themed size={metrics.iconSize} uniProps={selected ? selectedColor : mutedColor} />
    ));
  const dot = state ? (
    <View style={styles.stateCutout}>
      <View
        style={[
          styles.state,
          state === "success" && styles.stateSuccess,
          state === "warning" && styles.stateWarning,
          state === "error" && styles.stateError,
        ]}
      />
    </View>
  ) : null;
  return (
    <Tooltip delayDuration={300}>
      <TooltipTrigger asChild>
        <PressHighlight
          accessible={!hidden}
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityState={selected ? SELECTED : undefined}
          tabIndex={hidden ? -1 : undefined}
          dataSet={
            touch && metrics.size < SIDEBAR_TOUCH_CONTROL_HEIGHT ? VORTON_INLINE_PILL : undefined
          }
          onPress={onPress}
          style={buttonStyle}
          highlightStyle={sidebarContainerRowStyles.rowPressed}
          testID={testID}
        >
          <View style={[styles.iconWrap, iconBoxStyle]}>
            {glyph}
            {dot}
          </View>
        </PressHighlight>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="center" offset={8}>
        <Text style={styles.tooltipText}>{label}</Text>
      </TooltipContent>
    </Tooltip>
  );
}

function PageShortcut({
  page,
  toTop,
  hidden,
  metrics,
}: {
  page: SidebarPageId;
  toTop: () => void;
  hidden: boolean;
  metrics: ButtonMetrics;
}) {
  const { t } = useTranslation();
  const pathname = usePathname();
  const open = useCallback(() => {
    toTop();
    if (page === "dashboard") router.navigate("/dashboard");
    else if (page === "history") router.push(buildSessionsRoute());
    else router.push(buildSchedulesRoute());
  }, [page, toTop]);
  let label = "Dashboard";
  let selected = pathname === "/dashboard";
  if (page === "history") {
    label = t(builtinSidebarNavLabelKey("history"));
    selected = pathname.includes("/sessions");
  } else if (page === "schedules") {
    label = t(builtinSidebarNavLabelKey("schedules"));
    selected = pathname.includes("/schedules");
  }
  return (
    <ShortcutButton
      icon={PAGE_ICONS[page]}
      label={label}
      selected={selected}
      hidden={hidden}
      onPress={open}
      metrics={metrics}
      testID={`sidebar-shortcut-${page}`}
    />
  );
}

function SectionShortcut({
  kind,
  icon,
  count,
  state,
  detailLabel,
  toTop,
  hidden,
  metrics,
}: {
  kind: GlobalCardKind;
  icon: LucideIcon;
  count?: number;
  state: StatusBadgeVariant | null;
  detailLabel?: string;
  toTop: () => void;
  hidden: boolean;
  metrics: ButtonMetrics;
}) {
  const { t } = useTranslation();
  const docked = useIsDockedChrome();
  const open = useCallback(() => {
    if (openGlobalCardModal(kind)) return;
    toTop();
    expandGlobalCard(kind, useGlobalCardsPresence.getState().exclusive);
  }, [kind, toTop]);
  const bubbleSize = metrics.iconSize + 2;
  const openCount = count ?? 0;
  const useCheckmarkIcon = kind === "globalQuestions" && !docked && openCount <= 0;
  const customIcon = useMemo(() => {
    if (kind !== "globalQuestions" || docked || openCount <= 0) return undefined;
    return isWeb ? (
      <QuestionsBubbleIcon
        count={openCount}
        size={bubbleSize}
        color="currentColor"
        countTestID="sidebar-shortcut-globalQuestions-count"
      />
    ) : (
      <ThemedQuestionsBubble
        count={openCount}
        size={bubbleSize}
        uniProps={bubbleMutedColor}
        countTestID="sidebar-shortcut-globalQuestions-count"
      />
    );
  }, [bubbleSize, docked, kind, openCount]);
  let baseLabel = t("sidebar.pinned.title");
  if (kind === "globalPreviews") baseLabel = "Live previews";
  else if (kind === "globalQuestions") baseLabel = "Questions";
  const label = state && detailLabel ? `${baseLabel} · ${detailLabel}` : baseLabel;
  return (
    <ShortcutButton
      icon={useCheckmarkIcon ? MessageCircleCheck : icon}
      customIcon={customIcon}
      customIconSize={customIcon ? bubbleSize : undefined}
      label={label}
      state={state}
      hidden={hidden}
      onPress={open}
      metrics={metrics}
      testID={`sidebar-shortcut-${kind}`}
    />
  );
}

/** The page rows and global sections the pinned icon row stands in for. */
function useStickyShortcutItems() {
  const pages = useSidebarPageRows();
  const shown = useGlobalCardsPresence((state) => state.shown);
  return useMemo(() => {
    const sections = GLOBAL_CARD_KINDS.filter((kind) => shown.has(kind) && SECTION_ICONS[kind]);
    return { pages, sections };
  }, [pages, shown]);
}

/** Whether the pinned icon row leads back to the sidebar's very top, as a page or section does. */
export function useHasStickyShortcuts(): boolean {
  const { pages, sections } = useStickyShortcutItems();
  return pages.length + sections.length > 0;
}

/**
 * A fixed row of icons for the page rows and global sections that scroll with the sidebar.
 * Slides smoothly in from the top once the top block scrolls past, matches the upper toolbar's
 * rounded-rectangle buttons and outer icon alignment, and carries attention dots when needed.
 */
export function SidebarStickyShortcuts() {
  const visible = useSidebarScrollTop((state) => state.stickyShortcutsVisible);
  const scrollToTop = useSidebarScrollTop((state) => state.scrollToTop);
  const items = useStickyShortcutItems();
  const cardStates = useGlobalCardStates((state) => state.states);
  const toTop = useCallback(() => scrollToTop?.(), [scrollToTop]);
  const graphs = useGraphsLink({ onBeforeNavigate: toTop });
  const buildQueue = useBuildQueueLink({ onBeforeNavigate: toTop });
  const touch = useVortonTouch();
  const hairline = useIsHairlineAffordance();
  const sidebarControlHeight = useThemeDimension("sidebarControlHeight");
  const controlRadius = useThemeDimension("controlRadius");
  const sidebarWidth = useSidebarWidth();
  const [measuredWidth, setMeasuredWidth] = useState(0);
  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    const next = Math.round(event.nativeEvent.layout.width);
    if (next > 0) setMeasuredWidth((current) => (current === next ? current : next));
  }, []);

  const availableIds = useMemo<StickyShortcutId[]>(() => {
    const ids: StickyShortcutId[] = [...items.pages];
    if (graphs.shown) ids.push("graphs");
    if (buildQueue.shown) ids.push("buildQueue");
    for (const kind of items.sections) {
      if (kind === "globalPinned" || kind === "globalPreviews" || kind === "globalQuestions") {
        ids.push(kind);
      }
    }
    return ids;
  }, [buildQueue.shown, graphs.shown, items.pages, items.sections]);

  const fallbackWidth = Number.isFinite(sidebarWidth)
    ? Math.max(0, sidebarWidth - 2 * panelSpacingForWidth(sidebarWidth))
    : 0;
  const rowWidth = measuredWidth > 0 ? measuredWidth : fallbackWidth;
  const minSize = touch ? SIDEBAR_TOUCH_CONTROL_HEIGHT : MIN_DESKTOP_BUTTON_SIZE;
  const visibleIds = useMemo(
    () => new Set(selectVisibleStickyShortcuts({ available: availableIds, rowWidth, minSize })),
    [availableIds, minSize, rowWidth],
  );
  const itemCount = visibleIds.size;
  const { metrics, edgeInset } = useMemo(
    () =>
      resolveStickyShortcutButtonMetrics({
        rowWidth,
        itemCount,
        maxSize: touch ? SIDEBAR_TOUCH_CONTROL_HEIGHT : sidebarControlHeight,
        minSize,
        controlRadius,
        hairline,
      }),
    [controlRadius, hairline, itemCount, minSize, rowWidth, sidebarControlHeight, touch],
  );
  useEffect(() => {
    if (itemCount > 0) reportSidebarStickyShortcutsLead(metrics.size + 4);
  }, [itemCount, metrics.size]);
  const rowInsetStyle = useMemo(
    () => (edgeInset > 0 ? inlineUnistylesStyle({ paddingHorizontal: edgeInset }) : null),
    [edgeInset],
  );

  if (itemCount === 0) return null;
  if (!isWeb && !visible) return null;
  const hidden = !visible;
  return (
    <View
      style={styles.clip}
      pointerEvents={visible ? "box-none" : "none"}
      aria-hidden={hidden || undefined}
      accessibilityElementsHidden={hidden}
      importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
      testID={visible ? "sidebar-sticky-shortcuts" : undefined}
    >
      <View
        style={[styles.bar, visible ? styles.barVisible : styles.barHidden]}
        pointerEvents={visible ? "box-none" : "none"}
        onLayout={handleLayout}
      >
        <View style={[styles.row, rowInsetStyle]}>
          {items.pages.map((page) =>
            visibleIds.has(page) ? (
              <PageShortcut
                key={page}
                page={page}
                toTop={toTop}
                hidden={hidden}
                metrics={metrics}
              />
            ) : null,
          )}
          {graphs.shown && visibleIds.has("graphs") ? (
            <ShortcutButton
              icon={GRAPHS_ICON}
              label={graphs.label}
              selected={graphs.selected}
              state={graphs.state}
              hidden={hidden}
              onPress={graphs.open}
              metrics={metrics}
              testID="sidebar-shortcut-graphs"
            />
          ) : null}
          {buildQueue.shown && visibleIds.has("buildQueue") ? (
            <ShortcutButton
              icon={BUILD_QUEUE_ICON}
              label={buildQueue.label}
              selected={buildQueue.selected}
              hidden={hidden}
              onPress={buildQueue.open}
              metrics={metrics}
              testID="sidebar-shortcut-build-queue"
            />
          ) : null}
          {items.sections.map((kind) =>
            visibleIds.has(kind as StickyShortcutId) ? (
              <SectionShortcut
                key={kind}
                kind={kind}
                icon={SECTION_ICONS[kind] ?? Pin}
                count={cardStates[kind]?.count}
                state={cardStates[kind]?.state ?? null}
                detailLabel={cardStates[kind]?.label}
                toTop={toTop}
                hidden={hidden}
                metrics={metrics}
              />
            ) : null,
          )}
        </View>
        <View pointerEvents="none" style={styles.fade} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // 4px bleed on top and sides keeps the keyboard focus ring (2px ring + 2px offset) unclipped.
  clip: {
    position: "absolute",
    top: -4,
    left: -4,
    right: -4,
    paddingTop: 4,
    paddingLeft: 4,
    paddingRight: 4,
    zIndex: 2,
    overflow: "hidden",
  },
  bar: {
    _web: {
      transitionProperty: "transform, opacity, visibility",
      transitionTimingFunction: "cubic-bezier(0.22, 1, 0.36, 1)",
      willChange: "transform, opacity",
    },
  },
  barVisible: {
    opacity: 1,
    transform: [{ translateY: 0 }],
    _web: {
      visibility: "visible",
      transitionDuration: "180ms, 180ms, 0ms",
      transitionDelay: "0ms, 0ms, 0ms",
    },
  },
  barHidden: {
    opacity: 0,
    transform: [{ translateY: -64 }],
    _web: {
      visibility: "hidden",
      transitionDuration: "180ms, 180ms, 0ms",
      transitionDelay: "0ms, 0ms, 180ms",
    },
  },
  row: {
    flexDirection: "row",
    flexWrap: "nowrap",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: theme.spacing[1],
    backgroundColor: theme.colors.surfaceSidebar,
  },
  fade: {
    height: 16,
    _web: {
      backgroundImage: `linear-gradient(to bottom, ${theme.colors.surfaceSidebar} 0%, transparent 100%)`,
    },
  },
  button: {
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  iconWrap: {
    position: "relative",
    alignItems: "center",
    justifyContent: "center",
  },
  stateCutout: {
    position: "absolute",
    right: -3,
    bottom: -3,
    padding: 1.5,
    borderRadius: theme.borderRadius.full,
    ...followRowSurface(theme.colors.surfaceSidebar),
  },
  state: {
    width: 6,
    height: 6,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.foregroundMuted,
  },
  stateSuccess: { backgroundColor: theme.colors.statusSuccess },
  stateWarning: { backgroundColor: theme.colors.statusWarning },
  stateError: { backgroundColor: theme.colors.statusDanger },
  buttonHairline: {
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.controlBorder,
  },
  buttonIdle: hoverStyle(
    {
      backgroundColor: theme.colors.surfaceSidebarHover,
      color: theme.colors.foreground,
      ...rowSurface(theme.colors.surfaceSidebarHover),
    },
    { color: theme.colors.foregroundMuted },
  ),
  buttonSelected: {
    backgroundColor: theme.colors.surfaceSidebarSelected,
    ...rowSurface(theme.colors.surfaceSidebarSelected),
    _web: { color: theme.colors.foreground },
  },
  tooltipText: {
    fontSize: theme.fontSize.base,
    color: theme.colors.popoverForeground,
  },
}));
