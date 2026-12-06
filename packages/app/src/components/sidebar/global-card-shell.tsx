import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";
import { SidebarDisclosureBody } from "./disclosure-body";
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { View, type LayoutChangeEvent } from "react-native";
import { ScrollView } from "@/components/ui/scroll-view";
import { StyleSheet } from "react-native-unistyles";
import { useWindowDimensions } from "@/appearance/interface-geometry";
import { DraggedCardHeightHandle, useDraggedCardHeight } from "@/components/card-height-handle";
import { CardDisclosure } from "@/agent-stream/card-disclosure";
import { TaskCard, TaskCardHeader } from "@/agent-stream/task-card";
import { CountBadge } from "@/components/ui/count-badge";
import { usePanelStore } from "@/stores/panel-store";
import { SUPPORTING_CARD_DEFAULTS } from "@/stores/panel-store/state";
import { SidebarInsetContext, SidebarSectionRule } from "./sidebar-separator";
import { useSidebarListReach } from "./list-reach";

/** Cards that span every thread and account, as opposed to the focused tab's right-hand cards. */
export type GlobalCardKind = "globalPreviews" | "globalQuestions" | "globalQuota";
export const GLOBAL_CARD_KINDS: readonly GlobalCardKind[] = [
  "globalPreviews",
  "globalQuestions",
  "globalQuota",
];

/** Below this height, one card opens at a time so the workspace list keeps its room. */
const EXCLUSIVE_HEIGHT = 720;

interface GlobalCardLayout {
  exclusive: boolean;
  maxBodyHeight: number;
  /** Cards currently shown; a hidden card never closes a visible one. */
  shown: ReadonlySet<GlobalCardKind>;
  setShown: (kind: GlobalCardKind, shown: boolean) => void;
}
export const GlobalCardLayoutContext = createContext<GlobalCardLayout>({
  exclusive: false,
  maxBodyHeight: 240,
  shown: new Set(),
  setShown: () => {},
});

/** Each card body is capped so the cards never take more than about half of the sidebar. */
export function globalCardLayout(
  windowHeight: number,
): Pick<GlobalCardLayout, "exclusive" | "maxBodyHeight"> {
  const exclusive = windowHeight < EXCLUSIVE_HEIGHT;
  const share = exclusive ? 0.4 : 0.25;
  return { exclusive, maxBodyHeight: Math.max(120, Math.round(windowHeight * share)) };
}

type PanelState = ReturnType<typeof usePanelStore.getState>;

/** Whether `kind` renders open, given the saved choices and the layout. */
export function isSectionExpanded(
  state: PanelState,
  kind: GlobalCardKind,
  exclusive: boolean,
  shown: ReadonlySet<GlobalCardKind>,
): boolean {
  const open = (card: GlobalCardKind) =>
    state.supportingCardExpanded[card] ?? SUPPORTING_CARD_DEFAULTS[card];
  if (!open(kind)) return false;
  // Choices saved on a taller screen may leave several open; the first in order wins here.
  return (
    !exclusive ||
    GLOBAL_CARD_KINDS.slice(0, GLOBAL_CARD_KINDS.indexOf(kind)).every(
      (card) => !shown.has(card) || !open(card),
    )
  );
}

/** The device remembers each card's state; small screens close the others when one opens. */
export function useGlobalCardDisclosure(kind: GlobalCardKind) {
  const { exclusive, shown, setShown } = useContext(GlobalCardLayoutContext);
  useLayoutEffect(() => {
    setShown(kind, true);
    return () => setShown(kind, false);
  }, [kind, setShown]);
  const expanded = usePanelStore((state) => isSectionExpanded(state, kind, exclusive, shown));
  const toggle = useCallback(() => {
    const store = usePanelStore.getState();
    const next = !expanded;
    store.setSupportingCardExpanded(kind, next, "sidebar");
    if (next && exclusive) {
      for (const other of GLOBAL_CARD_KINDS) {
        if (other !== kind) store.setSupportingCardExpanded(other, false, "sidebar");
      }
    }
  }, [exclusive, expanded, kind]);
  return [expanded, toggle] as const;
}

const SectionContext = createContext(false);

/**
 * Horizontal divider bleed inside a footer section. Global sections now span the navigation card
 * edge-to-edge in both collapsed and expanded states, so dividers inside their body already reach
 * both edges without extra negative margins.
 */
export function useSectionDividerBleed(): number {
  useContext(SectionContext);
  return 0;
}

/** Margin and padding that carry a top divider to the card edges; `padding` is the content's own. */
export function sectionDividerBleedStyle(bleed: number, padding = 0) {
  return bleed > 0 ? { marginHorizontal: -bleed, paddingHorizontal: padding + bleed } : null;
}

/** Dragging never lets the cards take more than this share of the window. */
const MAX_DRAGGED_SHARE = 0.75;
// Keep the toolbar, notice, section heading and identity footer inside a short viewport.
const SIDEBAR_FIXED_RESERVE = 280;

/**
 * A collapsible section of the sidebar footer block. It sits inside the navigation card without
 * its own card chrome, below a partial-width rule. While open, that rule is the section's resize
 * grip: dragging it up grows the body, and a double press returns to automatic height.
 */
export function GlobalCard({
  kind,
  title,
  icon,
  count,
  countLabel,
  actions,
  testID,
  children,
}: {
  kind: GlobalCardKind;
  title: string;
  icon: ReactNode;
  count: number;
  countLabel: string;
  actions?: ReactNode;
  testID: string;
  children: ReactNode;
}) {
  const [expanded, toggle] = useGlobalCardDisclosure(kind);
  const sidebarInset = useContext(SidebarInsetContext);
  // Every footer section stays edge-to-edge collapsed and expanded so toggling never shifts margins.
  const sectionStyle = useMemo(
    () => [styles.section, inlineUnistylesStyle({ marginHorizontal: -sidebarInset })],
    [sidebarInset],
  );
  const { maxBodyHeight, shown } = useContext(GlobalCardLayoutContext);
  const listReaches = useSidebarListReach((state) => state.reaches);
  // The first section's rule is the footer block's top edge, drawn only where the list meets it.
  const leading = GLOBAL_CARD_KINDS.find((candidate) => shown.has(candidate)) === kind;
  const badge = useMemo(
    () => (
      <CountBadge
        count={count}
        label={String(count)}
        accessibilityLabel={countLabel}
        testID={`${testID}-count`}
      />
    ),
    [count, countLabel, testID],
  );
  const { height: windowHeight } = useWindowDimensions();
  const dragged = useDraggedCardHeight(testID);
  const [bodyHeight, setBodyHeight] = useState(0);
  const maxDraggedHeight = Math.max(
    44,
    Math.min(Math.round(windowHeight * MAX_DRAGGED_SHARE), windowHeight - SIDEBAR_FIXED_RESERVE),
  );
  // A height dragged on a taller window still leaves the workspace list its room here.
  const bodyStyle = useMemo(
    () =>
      dragged.height === undefined
        ? { maxHeight: Math.min(maxBodyHeight, maxDraggedHeight) }
        : { height: Math.min(dragged.height, maxDraggedHeight) },
    [dragged.height, maxBodyHeight, maxDraggedHeight],
  );
  const onBodyLayout = useCallback((event: LayoutChangeEvent) => {
    setBodyHeight(event.nativeEvent.layout.height);
  }, []);
  return (
    <View style={styles.sectionContainer} testID={`${testID}-section`}>
      <SidebarSectionRule testID={`${testID}-rule`} lineHidden={leading && !listReaches}>
        {expanded ? (
          <DraggedCardHeightHandle
            card={dragged}
            cardKey={testID}
            height={bodyHeight}
            maxHeight={maxDraggedHeight}
            placement="divider"
          />
        ) : null}
      </SidebarSectionRule>
      <TaskCard scrollBody={false} flushBody flushFrame testID={testID} style={sectionStyle}>
        <TaskCardHeader>
          <CardDisclosure
            icon={icon}
            title={title}
            expanded={expanded}
            onPress={toggle}
            edgeToEdge
            count={badge}
            testID={`${testID}-toggle`}
          />
          {actions}
        </TaskCardHeader>
        <SidebarDisclosureBody expanded={expanded}>
          <SectionBody style={bodyStyle} onLayout={onBodyLayout} testID={`${testID}-body-scroll`}>
            {children}
          </SectionBody>
        </SidebarDisclosureBody>
      </TaskCard>
    </View>
  );
}

/**
 * The scrolling body spans the navigation card's full width (matching the flush section frame),
 * while each child row keeps its own `proseInset` horizontal padding so margins stay identical
 * between collapsed and expanded states.
 */
function SectionBody({
  style,
  onLayout,
  testID,
  children,
}: {
  style: { maxHeight: number } | { height: number };
  onLayout: (event: LayoutChangeEvent) => void;
  testID: string;
  children: ReactNode;
}) {
  const scrollStyle = useMemo(() => [style, styles.flushScroll], [style]);
  return (
    <ScrollView
      style={scrollStyle}
      onLayout={onLayout}
      nestedScrollEnabled
      keyboardShouldPersistTaps="handled"
      testID={testID}
    >
      <SectionContext.Provider value>{children}</SectionContext.Provider>
    </ScrollView>
  );
}

// The navigation card supplies the surface; a section only contributes its rule and content.
const styles = StyleSheet.create({
  sectionContainer: { flexShrink: 1, minHeight: 0 },
  section: {
    flexShrink: 1,
    minHeight: 0,
    backgroundColor: "transparent",
    borderWidth: 0,
    borderRadius: 0,
  },
  flushScroll: { flexShrink: 1, minHeight: 0 },
});
