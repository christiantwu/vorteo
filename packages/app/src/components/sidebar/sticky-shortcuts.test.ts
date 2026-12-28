import { describe, expect, it } from "vitest";
import {
  resolveStickyShortcutButtonMetrics,
  selectVisibleStickyShortcuts,
  type StickyShortcutId,
} from "./sticky-shortcuts-model";

const ALL_SHORTCUTS: readonly StickyShortcutId[] = [
  "dashboard",
  "history",
  "schedules",
  "graphs",
  "buildQueue",
  "globalPinned",
  "globalPreviews",
  "globalQuestions",
];

describe("selectVisibleStickyShortcuts", () => {
  it("keeps all shortcuts on a wide single row", () => {
    expect(
      selectVisibleStickyShortcuts({
        available: ALL_SHORTCUTS,
        rowWidth: 260,
        minSize: 28,
      }),
    ).toEqual(ALL_SHORTCUTS);
  });

  it("drops middle optional icons first while always keeping Dashboard, Graphs, Pinned, and Questions", () => {
    // 244 / 44 = 5 slots on touch -> 4 core + 1 optional (globalPreviews), in visual order.
    expect(
      selectVisibleStickyShortcuts({
        available: ALL_SHORTCUTS,
        rowWidth: 244,
        minSize: 44,
      }),
    ).toEqual(["dashboard", "graphs", "globalPinned", "globalPreviews", "globalQuestions"]);

    // 184 / 44 = 4 slots -> core 4 only.
    expect(
      selectVisibleStickyShortcuts({
        available: ALL_SHORTCUTS,
        rowWidth: 184,
        minSize: 44,
      }),
    ).toEqual(["dashboard", "graphs", "globalPinned", "globalQuestions"]);

    // Even narrower than 4 * 44 -> still keeps the 4 core icons without dropping them.
    expect(
      selectVisibleStickyShortcuts({
        available: ALL_SHORTCUTS,
        rowWidth: 140,
        minSize: 44,
      }),
    ).toEqual(["dashboard", "graphs", "globalPinned", "globalQuestions"]);
  });

  it("adds middle optional icons progressively as width grows", () => {
    // 6 slots -> 4 core + globalPreviews + buildQueue.
    expect(
      selectVisibleStickyShortcuts({
        available: ALL_SHORTCUTS,
        rowWidth: 168,
        minSize: 28,
      }),
    ).toEqual([
      "dashboard",
      "graphs",
      "buildQueue",
      "globalPinned",
      "globalPreviews",
      "globalQuestions",
    ]);

    // 7 slots -> 4 core + globalPreviews + buildQueue + schedules.
    expect(
      selectVisibleStickyShortcuts({
        available: ALL_SHORTCUTS,
        rowWidth: 196,
        minSize: 28,
      }),
    ).toEqual([
      "dashboard",
      "schedules",
      "graphs",
      "buildQueue",
      "globalPinned",
      "globalPreviews",
      "globalQuestions",
    ]);
  });
});

describe("resolveStickyShortcutButtonMetrics", () => {
  it("keeps the core icons on a single row even below minSize", () => {
    const { metrics } = resolveStickyShortcutButtonMetrics({
      rowWidth: 140,
      itemCount: 4,
      maxSize: 44,
      minSize: 44,
      controlRadius: 10,
      hairline: false,
    });
    expect(metrics.size * 4).toBeLessThanOrEqual(140);
    expect(metrics.size).toBeGreaterThanOrEqual(24);
  });
});
