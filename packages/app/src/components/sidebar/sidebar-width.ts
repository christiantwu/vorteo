import { useIsDockedChrome } from "@/appearance/shape";
import { COMPACT_SIDEBAR_WIDTH, SIDEBAR_COMPACT_SNAP_WIDTH } from "@/stores/panel-store/state";
import { useVortonTouch } from "@/vorton-touch";
import { createContext, useContext } from "react";

// Measured panel width also follows an in-progress drag, without changing preferences.
export const SidebarWidthContext = createContext(Infinity);
export const SIDEBAR_OPTIONAL_MARKS_WIDTH = 280;
/** Below this on touch devices (where ⋮ permanently reserves a row slot), hide the Tasks flower. */
export const SIDEBAR_TOUCH_TASKS_FLOWER_WIDTH = 360;
/** Below this, the threads heading keeps its words whole and drops its counts. */
export const SIDEBAR_COUNTS_WIDTH = 220;

/**
 * Whether the window leaves the sidebar room to expand. False where it forces the rail, so the
 * rail's Expand and "Show project in sidebar" are disabled and say why instead of doing nothing.
 */
export const SidebarCanExpandContext = createContext(true);
export const SIDEBAR_EXPAND_NEEDS_ROOM = "Widen the window to expand the sidebar";

export function useSidebarWidth() {
  return useContext(SidebarWidthContext);
}

/**
 * Whether sidebar rows should show the Tasks progress flower. On narrow touch sidebars, each row
 * already reserves a permanent ⋮ slot so hiding the flower preserves title room; wider touch
 * sidebars, pointer devices, and Strata keep it.
 */
export function useShowSidebarTasksFlower(): boolean {
  const docked = useIsDockedChrome();
  const touch = useVortonTouch();
  const width = useSidebarWidth();
  if (docked || !touch) return true;
  return width >= SIDEBAR_TOUCH_TASKS_FLOWER_WIDTH;
}

/** Retained rows use the panel's visible width, rounded down for their spacing budget. */
export function sidebarPresentationWidth(width: number) {
  if (width <= SIDEBAR_COMPACT_SNAP_WIDTH) return COMPACT_SIDEBAR_WIDTH;
  return Math.floor(width);
}
