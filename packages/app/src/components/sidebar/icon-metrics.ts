import type { Theme } from "@/styles/theme";

/**
 * Unified optical icon metrics for standard (floating) themes in the left sidebar.
 *
 * Every standard-theme sidebar icon targets ~1.10px rendered stroke width and balanced
 * `foregroundMuted` resting visibility so the top toolbar, navigation grid, section headings,
 * count badges, scrolled shortcuts, and compact rail read as one cohesive set.
 * Docked (Strata) themes retain their own original sizes, stroke widths, and colors.
 */
export const SIDEBAR_UNIFIED_ICON_SIZE = 16;
export const SIDEBAR_UNIFIED_ICON_STROKE = 1.65;
export const SIDEBAR_UNIFIED_TOGGLE_SIZE = 17;
export const SIDEBAR_UNIFIED_TOGGLE_STROKE = 1.55;
export const SIDEBAR_UNIFIED_FOLDER_SIZE = 15;
export const SIDEBAR_UNIFIED_TRAILING_SIZE = 15;
export const SIDEBAR_UNIFIED_POSTPONED_SIZE = 13;
export const SIDEBAR_UNIFIED_POSTPONED_STROKE = 1.75;
export const SIDEBAR_UNIFIED_BUBBLE_STROKE = 1.4;
export const SIDEBAR_UNIFIED_LEADING_SLOT = 19;
export const SIDEBAR_UNIFIED_COUNT_BOX = 18;

/** Standard themes render nav icons at 16px / 1.65 stroke in `foregroundMuted`; docked keeps 14px calm. */
export function sidebarNavIconProps(theme: Theme, selected = false) {
  if (theme.docked) {
    return {
      size: 14,
      color: selected ? theme.colors.foreground : theme.colors.foregroundExtraMuted,
    };
  }
  return {
    size: SIDEBAR_UNIFIED_ICON_SIZE,
    strokeWidth: SIDEBAR_UNIFIED_ICON_STROKE,
    color: selected ? theme.colors.foreground : theme.colors.foregroundMuted,
  };
}

export const sidebarNavCalmIconProps = (theme: Theme) => sidebarNavIconProps(theme, false);
export const sidebarNavSelectedIconProps = (theme: Theme) => sidebarNavIconProps(theme, true);
