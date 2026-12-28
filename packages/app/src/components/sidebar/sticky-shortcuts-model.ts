import { SIDEBAR_UNIFIED_ICON_SIZE } from "./icon-metrics";

export const MIN_DESKTOP_BUTTON_SIZE = 28;
const MIN_FORCED_SINGLE_ROW_BUTTON_SIZE = 24;
const UPPER_TOOLBAR_ICON_SIZE = 16;

export type StickyShortcutId =
  | "dashboard"
  | "history"
  | "schedules"
  | "graphs"
  | "buildQueue"
  | "globalPinned"
  | "globalPreviews"
  | "globalQuestions";

export interface StickyShortcutButtonMetrics {
  size: number;
  radius: number;
  iconSize: number;
  hairline: boolean;
}

/** Core shortcuts always kept on narrow single-row sidebars. */
const CORE_SHORTCUT_IDS: ReadonlySet<StickyShortcutId> = new Set([
  "dashboard",
  "graphs",
  "globalPinned",
  "globalQuestions",
]);

/** Optional middle shortcuts added only while the single row has room at >= minSize. */
const OPTIONAL_SHORTCUT_PRIORITY: readonly StickyShortcutId[] = [
  "globalPreviews",
  "buildQueue",
  "schedules",
  "history",
];

/**
 * Keeps the sticky shortcut bar strictly single-row: Dashboard, Graphs, Pinned, and Questions are
 * always retained when available, while optional middle icons appear only when the row is wide
 * enough to fit them at `minSize`. Visual order matches `available`.
 */
export function selectVisibleStickyShortcuts(input: {
  available: readonly StickyShortcutId[];
  rowWidth: number;
  minSize: number;
}): StickyShortcutId[] {
  const { available, rowWidth, minSize } = input;
  if (available.length === 0 || rowWidth <= 0 || minSize <= 0) return [...available];
  const maxSlots = Math.floor(rowWidth / minSize);
  if (available.length <= maxSlots) return [...available];

  const kept = new Set<StickyShortcutId>();
  for (const id of available) {
    if (CORE_SHORTCUT_IDS.has(id)) kept.add(id);
  }
  let extraSlots = Math.max(0, maxSlots - kept.size);
  if (extraSlots > 0) {
    const availableSet = new Set(available);
    for (const id of OPTIONAL_SHORTCUT_PRIORITY) {
      if (extraSlots <= 0) break;
      if (availableSet.has(id) && !kept.has(id)) {
        kept.add(id);
        extraSlots -= 1;
      }
    }
  }
  return available.filter((id) => kept.has(id));
}

function edgeInsetFor(maxSize: number, size: number, iconSize: number): number {
  const upperIconInset = (maxSize - UPPER_TOOLBAR_ICON_SIZE) / 2;
  const ownIconInset = (size - iconSize) / 2;
  return Math.max(0, Math.round(upperIconInset - ownIconInset));
}

export function resolveStickyShortcutButtonMetrics(input: {
  rowWidth: number;
  itemCount: number;
  maxSize: number;
  minSize: number;
  controlRadius: number;
  hairline: boolean;
}): { metrics: StickyShortcutButtonMetrics; edgeInset: number } {
  const { rowWidth, itemCount, maxSize, minSize, controlRadius, hairline } = input;
  let size = maxSize;
  if (rowWidth > 0 && itemCount > 0 && maxSize * itemCount > rowWidth) {
    const exactFit = Math.floor(rowWidth / itemCount);
    const floorSize = Math.min(minSize, Math.max(MIN_FORCED_SINGLE_ROW_BUTTON_SIZE, exactFit));
    // Shrink only as needed, keeping outer icon glyphs aligned with the upper toolbar buttons.
    let candidate = Math.max(floorSize, exactFit);
    for (let step = 0; step < 3; step += 1) {
      const iconSize = candidate >= 32 ? SIDEBAR_UNIFIED_ICON_SIZE : 15;
      const inset = edgeInsetFor(maxSize, candidate, iconSize);
      const next = Math.max(floorSize, Math.floor((rowWidth - 2 * inset) / itemCount));
      if (next >= candidate) break;
      candidate = next;
    }
    size = Math.min(maxSize, candidate);
  }
  const iconSize = size >= 32 ? SIDEBAR_UNIFIED_ICON_SIZE : 15;
  // Keep a rounded-rectangle silhouette like the upper toolbar even when shrunk on narrow sidebars.
  const radius = Math.min(controlRadius, Math.round(size * 0.36));
  const maxInset =
    rowWidth > 0 && itemCount > 0 ? Math.max(0, Math.floor((rowWidth - size * itemCount) / 2)) : 0;
  const edgeInset = Math.min(edgeInsetFor(maxSize, size, iconSize), maxInset);
  return { metrics: { size, radius, iconSize, hairline }, edgeInset };
}
