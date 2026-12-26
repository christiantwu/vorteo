import type { ComponentType, ReactNode } from "react";
import { Text, View } from "react-native";
import { ChevronDown, ChevronRight } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { PressHighlight } from "@/components/ui/press-highlight";
import { Tooltip, TooltipContent, TooltipText, TooltipTrigger } from "@/components/ui/tooltip";
import { framedHoverSurface } from "@/styles/hover";
import type { Theme } from "@/styles/theme";
import { SIDEBAR_ROW_INSET, sidebarIndentStyle } from "./indent";

/** Centres the 12px arrow in the 16px slot where a thread's mark sits. */
const ARROW_NUDGE = 2;
/** The tree line column that Strata themes draw before a thread's line; classic themes have none. */
const STRATA_RAIL_WIDTH = SIDEBAR_ROW_INSET + 10;
const ACTION_HIT_SLOP = 10;

const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const ThemedChevronDown = withUnistyles(ChevronDown);
const ThemedChevronRight = withUnistyles(ChevronRight);

/**
 * One quiet line under a thread that stands for a group of rows: pressing it shows or hides them.
 */
export function SidebarFoldLine({
  label,
  accessibilityLabel,
  open,
  onToggle,
  indentLevel,
  testID,
  marks,
  action,
}: {
  label: string;
  accessibilityLabel: string;
  open: boolean;
  onToggle: () => void;
  indentLevel: number;
  testID: string;
  /** Drawn right after the label. */
  marks?: ReactNode;
  /** The button at the line's end, usually one that clears the rows. */
  action?: ReactNode;
}) {
  const Chevron = open ? ThemedChevronDown : ThemedChevronRight;
  return (
    <View style={[styles.row, sidebarIndentStyle(indentLevel, 0)]}>
      <PressHighlight
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        aria-expanded={open}
        onPress={onToggle}
        style={styles.line}
        highlightStyle={styles.pressed}
        testID={testID}
      >
        <Chevron size={12} uniProps={mutedColorMapping} />
        <Text style={styles.label} numberOfLines={1}>
          {label}
        </Text>
        {marks}
      </PressHighlight>
      {action}
    </View>
  );
}

type FoldLineIcon = ComponentType<{ size: number; uniProps: typeof mutedColorMapping }>;

/** The small button at the end of a fold line or of a row under it. */
export function SidebarLineAction({
  icon: Icon,
  label,
  description,
  onPress,
  testID,
}: {
  /** An icon wrapped with `withUnistyles`. */
  icon: FoldLineIcon;
  label: string;
  description?: string;
  onPress: () => void;
  testID: string;
}) {
  return (
    <Tooltip delayDuration={300}>
      <TooltipTrigger asChild>
        <PressHighlight
          accessibilityRole="button"
          accessibilityLabel={label}
          hitSlop={ACTION_HIT_SLOP}
          onPress={onPress}
          style={styles.action}
          highlightStyle={styles.pressed}
          testID={testID}
        >
          <Icon size={14} uniProps={mutedColorMapping} />
        </PressHighlight>
      </TooltipTrigger>
      <TooltipContent>
        <TooltipText label={label} description={description} />
      </TooltipContent>
    </Tooltip>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingRight: theme.spacing[2],
    marginBottom: theme.spacing[0.5],
    borderRadius: theme.borderRadius.lg,
    userSelect: "none",
    ...framedHoverSurface(theme.colors.surfaceSidebar, theme.colors.surfaceSidebarHover),
  },
  line: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minHeight: 28,
    paddingLeft: SIDEBAR_ROW_INSET + ARROW_NUDGE + (theme.appearance ? 0 : STRATA_RAIL_WIDTH),
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.lg,
  },
  action: {
    padding: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
    // Touch layouts grow the button to 44px; its icon stays in the middle, in line with the row.
    alignItems: "center",
    justifyContent: "center",
  },
  pressed: { backgroundColor: theme.colors.surfaceSidebarHover },
  label: {
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
