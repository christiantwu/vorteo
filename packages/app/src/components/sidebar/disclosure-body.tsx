import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import { View, type LayoutChangeEvent } from "react-native";
import Animated, {
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  withTiming,
} from "react-native-reanimated";
import { isWeb } from "@/constants/platform";
import { WebAnimationPanelActivity } from "@/utils/web-animation-active";

export const SIDEBAR_DISCLOSURE_DURATION = 180;
/** Two changes of height closer together than this are one movement, also when frames are slow. */
const SAME_MOVEMENT_MS = 250;
const bodyStyle = { flexShrink: 0 } as const;

const FoldedAwayContext = createContext(false);

/**
 * True inside a sidebar disclosure that is folded, or under one that is. Folded rows stay mounted,
 * so work that is only for rows on screen, such as asking the Host for something, waits for this.
 */
export function useIsFoldedAway(): boolean {
  return useContext(FoldedAwayContext);
}

/**
 * Retain body measurements so every sidebar disclosure closes as quickly as it opens. A body whose
 * content is itself folding out keeps to it: easing after a moving height would add up at every
 * level, and four levels would take over half a second.
 */
export function SidebarDisclosureBody({
  expanded,
  immediate = false,
  children,
}: {
  expanded: boolean;
  /** Follows the body's own height without easing, as while a grip under it is dragged. */
  immediate?: boolean;
  children: ReactNode;
}) {
  const [height, setHeight] = useState<number | null>(null);
  const [contentMoves, setContentMoves] = useState(false);
  const measuredAt = useRef(0);
  const measure = useCallback((event: LayoutChangeEvent) => {
    const now = Date.now();
    setContentMoves(now - measuredAt.current < SAME_MOVEMENT_MS);
    measuredAt.current = now;
    setHeight(event.nativeEvent.layout.height);
  }, []);
  // Folding out or away is always eased, whatever its content did last.
  const [settledFor, setSettledFor] = useState(expanded);
  if (settledFor !== expanded) {
    setSettledFor(expanded);
    setContentMoves(false);
  }
  const follows = immediate || (expanded && contentMoves);
  const foldedAway = useIsFoldedAway() || !expanded;
  const animatedStyle = useAnimatedStyle(
    () => ({
      height:
        height === null && expanded
          ? undefined
          : withTiming(expanded ? (height ?? 0) : 0, {
              duration: follows ? 0 : SIDEBAR_DISCLOSURE_DURATION,
              easing: Easing.out(Easing.cubic),
              reduceMotion: ReduceMotion.System,
            }),
      overflow: "hidden" as const,
      flexShrink: 1,
      minHeight: 0,
    }),
    [expanded, follows, height],
  );
  return (
    <Animated.View
      style={animatedStyle}
      pointerEvents={expanded ? "auto" : "none"}
      accessibilityElementsHidden={!expanded}
      importantForAccessibility={expanded ? "auto" : "no-hide-descendants"}
      {...(isWeb ? { inert: !expanded } : {})}
    >
      <View onLayout={measure} style={bodyStyle}>
        <FoldedAwayContext.Provider value={foldedAway}>
          <WebAnimationPanelActivity active={expanded}>{children}</WebAnimationPanelActivity>
        </FoldedAwayContext.Provider>
      </View>
    </Animated.View>
  );
}
