import { useCallback, useContext, useId, useLayoutEffect, useMemo, useState } from "react";
import { View, useWindowDimensions } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useShallow } from "zustand/shallow";
import { SidebarBuildQueueRow } from "@/build-queue/sidebar-row";
import { GlobalOpenQuestionsCard } from "@/open-questions/global-card";
import { GlobalLivePreviewsCard } from "@/previews/global-live-previews-card";
import { usePanelStore } from "@/stores/panel-store";
import { useIsDockedChrome } from "@/appearance/shape";
import { GlobalPinnedCard } from "./global-pinned-card";
import { useReportSectionsEndRuleShown, useReportSectionsShown } from "./footer-rules";
import { allocateGlobalCardHeights, computeGlobalCardBudget } from "./global-card-budget";
import {
  GlobalCardLayoutContext,
  SidebarHeightContext,
  globalCardKinds,
  globalCardLayout,
  isSectionExpanded,
  reportGlobalCardsPresence,
  type GlobalCardKind,
} from "./global-card-shell";
import { SidebarSectionRule } from "./sidebar-separator";

type HeightByKind = Partial<Record<GlobalCardKind, number>>;

function updateHeightMap(
  current: HeightByKind,
  kind: GlobalCardKind,
  next: number | undefined,
): HeightByKind {
  if (current[kind] === next) return current;
  const copy = { ...current };
  if (next === undefined) delete copy[kind];
  else copy[kind] = next;
  return copy;
}

/**
 * Quotas live in the identity row as timelines, so this holds the remaining sections.
 *
 * The global sections at the top of the sidebar footer block, inside the navigation card between
 * the workspace list and the footer rows. Each section hides itself, with its rule, while it has
 * nothing to show, so an idle installation keeps the full list. The Build queue comes first, next
 * to the page rows: it opens its page instead of folding, so it never needs a cut line. A rule
 * follows the sections only while the last one is open, where it clips that section's scrolling
 * body.
 */
export function SidebarGlobalCards({ onBeforeNavigate }: { onBeforeNavigate?: () => void }) {
  const { height: windowHeight } = useWindowDimensions();
  const measuredSidebarHeight = useContext(SidebarHeightContext);
  const sidebarHeight = measuredSidebarHeight ?? windowHeight;
  const [shown, setShownState] = useState<ReadonlySet<GlobalCardKind>>(() => new Set());
  const [nonExpandable, setNonExpandableState] = useState<ReadonlySet<GlobalCardKind>>(
    () => new Set(),
  );
  const [scrolling, setScrollingState] = useState<ReadonlySet<GlobalCardKind>>(() => new Set());
  const [buildQueueShown, setBuildQueueShown] = useState(false);
  const [draggedHeights, setDraggedHeights] = useState<HeightByKind>({});
  const [contentHeights, setContentHeights] = useState<HeightByKind>({});
  const [bodyShares, setBodyShares] = useState<HeightByKind>({});

  const setShown = useCallback((kind: GlobalCardKind, visible: boolean) => {
    setShownState((current) => {
      if (current.has(kind) === visible) return current;
      const next = new Set(current);
      if (visible) next.add(kind);
      else next.delete(kind);
      return next;
    });
  }, []);

  const reportModalOnly = useCallback((kind: GlobalCardKind, modalOnly: boolean) => {
    setNonExpandableState((current) => {
      if (current.has(kind) === modalOnly) return current;
      const next = new Set(current);
      if (modalOnly) next.add(kind);
      else next.delete(kind);
      return next;
    });
  }, []);

  const setScrolling = useCallback((kind: GlobalCardKind, isScrolling: boolean) => {
    setScrollingState((current) => {
      if (current.has(kind) === isScrolling) return current;
      const next = new Set(current);
      if (isScrolling) next.add(kind);
      else next.delete(kind);
      return next;
    });
  }, []);

  const reportDraggedHeight = useCallback((kind: GlobalCardKind, next: number | undefined) => {
    setDraggedHeights((current) => updateHeightMap(current, kind, next));
  }, []);

  const reportContentHeight = useCallback((kind: GlobalCardKind, next: number | undefined) => {
    setContentHeights((current) => updateHeightMap(current, kind, next));
  }, []);

  const reportBodyShare = useCallback((kind: GlobalCardKind, share: number | undefined) => {
    setBodyShares((current) => updateHeightMap(current, kind, share));
  }, []);

  const docked = useIsDockedChrome();
  const cardOrder = globalCardKinds(docked);
  const baseLayout = useMemo(() => globalCardLayout(sidebarHeight), [sidebarHeight]);
  const maxBodyHeights = useMemo(() => {
    const caps: HeightByKind = {};
    for (const kind of cardOrder) {
      const share = bodyShares[kind];
      if (share) caps[kind] = Math.max(baseLayout.maxBodyHeight, Math.round(sidebarHeight * share));
    }
    return caps;
  }, [baseLayout.maxBodyHeight, bodyShares, cardOrder, sidebarHeight]);
  const expandedFlags = usePanelStore(
    useShallow((state) =>
      cardOrder.map(
        (kind) =>
          shown.has(kind) &&
          isSectionExpanded(state, kind, baseLayout.exclusive, shown, nonExpandable, cardOrder),
      ),
    ),
  );
  const expandedKinds = useMemo(
    () => cardOrder.filter((_kind, index) => expandedFlags[index]),
    [cardOrder, expandedFlags],
  );
  // A row that opens a page takes the same room as a folded section's header.
  const shownCount = shown.size + Number(buildQueueShown);
  const totalBodyBudget = useMemo(
    () => computeGlobalCardBudget({ sidebarHeight, shownCount }),
    [shownCount, sidebarHeight],
  );
  const allocations = useMemo(
    () =>
      allocateGlobalCardHeights({
        totalBodyBudget,
        defaultMaxBodyHeight: baseLayout.maxBodyHeight,
        maxBodyHeights,
        expandedKinds,
        draggedHeights,
        contentHeights,
      }),
    [
      baseLayout.maxBodyHeight,
      contentHeights,
      draggedHeights,
      expandedKinds,
      maxBodyHeights,
      totalBodyBudget,
    ],
  );

  const layout = useMemo(
    () => ({
      ...baseLayout,
      shown,
      setShown,
      nonExpandable,
      reportModalOnly,
      scrolling,
      setScrolling,
      reportBodyShare,
      allocations,
      reportDraggedHeight,
      reportContentHeight,
    }),
    [
      allocations,
      baseLayout,
      nonExpandable,
      reportBodyShare,
      reportContentHeight,
      reportDraggedHeight,
      reportModalOnly,
      scrolling,
      setScrolling,
      setShown,
      shown,
    ],
  );

  const exclusive = baseLayout.exclusive;
  const reporter = useId();
  useLayoutEffect(() => {
    reportGlobalCardsPresence(reporter, { shown, exclusive });
  }, [exclusive, reporter, shown]);
  useLayoutEffect(() => () => reportGlobalCardsPresence(reporter, null), [reporter]);
  const last = cardOrder.findLast((kind) => shown.has(kind));
  const endRuleShown = last ? scrolling.has(last) : false;
  const reportShown = useReportSectionsShown();
  const reportEndRuleShown = useReportSectionsEndRuleShown();
  const anyShown = shown.size > 0 || buildQueueShown;
  useLayoutEffect(() => {
    reportShown?.(anyShown);
  }, [anyShown, reportShown]);
  useLayoutEffect(() => {
    reportEndRuleShown?.(endRuleShown);
  }, [endRuleShown, reportEndRuleShown]);
  useLayoutEffect(() => () => reportShown?.(false), [reportShown]);
  useLayoutEffect(() => () => reportEndRuleShown?.(false), [reportEndRuleShown]);
  return (
    <GlobalCardLayoutContext.Provider value={layout}>
      <View style={styles.stack} testID="sidebar-global-cards">
        <SidebarBuildQueueRow
          onBeforeNavigate={onBeforeNavigate}
          onShownChange={setBuildQueueShown}
        />
        {docked ? null : <GlobalOpenQuestionsCard onBeforeNavigate={onBeforeNavigate} />}
        <GlobalLivePreviewsCard onBeforeNavigate={onBeforeNavigate} />
        {/* A docked frame keeps pins with the list. */}
        {docked ? null : <GlobalPinnedCard onBeforeNavigate={onBeforeNavigate} />}
        {docked ? <GlobalOpenQuestionsCard onBeforeNavigate={onBeforeNavigate} /> : null}
        {endRuleShown ? <SidebarSectionRule testID="sidebar-global-cards-end-rule" /> : null}
      </View>
    </GlobalCardLayoutContext.Provider>
  );
}

const styles = StyleSheet.create({
  stack: { flexShrink: 1, minHeight: 0 },
});
