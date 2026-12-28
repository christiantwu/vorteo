import type {
  WorktreeStorageEntry,
  WorktreeStorageReport,
} from "@getpaseo/protocol/worktree-storage";
import { describe, expect, it } from "vitest";
import {
  MAX_MANUAL_REMOVE_PATHS,
  basenameOfPath,
  formatStorageBytes,
  isStorageReportCurrent,
  partitionWorktrees,
  reconcileWorktreeSelection,
  selectRemovableBatch,
  summarizeRemoveResults,
  summarizeStorageReport,
  toggleWorktreeSelection,
} from "./storage-cleanup-model";

function entry(overrides: Partial<WorktreeStorageEntry> & { path: string }): WorktreeStorageEntry {
  return {
    repository: "/repo/vorteo",
    branch: "feat/demo",
    clean: true,
    merged: true,
    lastUsedAt: "2026-12-10T00:00:00.000Z",
    threads: [],
    keptBecause: null,
    keptReasonText: null,
    own: null,
    installed: null,
    ...overrides,
  };
}

describe("storage-cleanup-model", () => {
  it("formats byte sizes cleanly", () => {
    expect(formatStorageBytes(0)).toBe("0 B");
    expect(formatStorageBytes(512)).toBe("512 B");
    expect(formatStorageBytes(2_500)).toBe("2.5 KB");
    expect(formatStorageBytes(150_000_000)).toBe("150 MB");
    expect(formatStorageBytes(1_460_000_000)).toBe("1.5 GB");
  });

  it("extracts basenames across POSIX and Windows separators", () => {
    expect(basenameOfPath("/Users/owner/wt/demo/")).toBe("demo");
    expect(basenameOfPath("C:\\repo\\wt\\demo")).toBe("demo");
  });

  it("partitions removable vs kept worktrees grouped largest-first", () => {
    const worktrees: WorktreeStorageEntry[] = [
      entry({
        path: "/wt/removable-1",
        own: { files: 10, bytes: 1_000 },
        installed: { files: 50, bytes: 50_000 },
      }),
      entry({
        path: "/wt/unmerged-1",
        keptBecause: "unmerged",
        keptReasonText: "It has commits that are not on the remote main branch",
      }),
      entry({
        path: "/wt/unmerged-2",
        keptBecause: "unmerged",
        keptReasonText: "It has commits that are not on the remote main branch",
      }),
      entry({
        path: "/wt/primary",
        keptBecause: "primary",
        keptReasonText: "It is a main checkout or a project's own folder",
      }),
    ];

    const result = partitionWorktrees(worktrees);
    expect(result.removable.map((item) => item.path)).toEqual(["/wt/removable-1"]);
    expect(result.kept.length).toBe(3);
    expect(result.keptGroups.map((group) => [group.reason, group.entries.length])).toEqual([
      ["unmerged", 2],
      ["primary", 1],
    ]);
  });

  it("summarizes report totals and reconciles stale selections", () => {
    const removable = entry({
      path: "/wt/removable-1",
      own: { files: 10, bytes: 2_000 },
      installed: { files: 40, bytes: 8_000 },
    });
    const kept = entry({
      path: "/wt/kept-1",
      keptBecause: "workspace-open",
      keptReasonText: "A workspace is open on it",
      own: { files: 5, bytes: 500 },
      installed: { files: 10, bytes: 1_500 },
    });
    const report: WorktreeStorageReport = {
      madeAt: "2026-12-27T00:00:00.000Z",
      idleDays: 7,
      stoppedEarly: false,
      worktrees: [removable, kept],
      notLookedAt: [],
      unreadableRepositories: [],
      damagedThreadRecords: 0,
      sizes: {
        worktreesMeasured: 2,
        own: { files: 15, bytes: 2_500 },
        installed: { files: 50, bytes: 9_500 },
      },
      savedFiles: {
        conversations: {
          listedThreads: { files: 2, bytes: 100 },
          archivedThreads: { files: 3, bytes: 200 },
          noThread: { files: 1, bytes: 50 },
        },
        runOutput: { files: 4, bytes: 400 },
        threads: [],
      },
    };

    const summary = summarizeStorageReport(report);
    expect(summary.totalCount).toBe(2);
    expect(summary.removableCount).toBe(1);
    expect(summary.keptCount).toBe(1);
    expect(summary.removableOwnBytes).toBe(2_000);
    expect(summary.removableInstalledBytes).toBe(8_000);
    expect(summary.savedConversationsBytes).toBe(350);
    expect(summary.savedRunOutputBytes).toBe(400);

    const reconciled = reconcileWorktreeSelection(
      new Set(["/wt/removable-1", "/wt/kept-1", "/wt/gone"]),
      [removable],
    );
    expect([...reconciled]).toEqual(["/wt/removable-1"]);
  });

  it("summarizes mixed remove results with skipped reasons", () => {
    const summary = summarizeRemoveResults([
      { path: "/wt/ok", removed: true, keptBecause: null, reason: null },
      {
        path: "/wt/busy",
        removed: false,
        keptBecause: "in-use",
        reason: "A terminal, the Host itself or another worktree is in it",
      },
    ]);
    expect(summary.removedCount).toBe(1);
    expect(summary.skippedCount).toBe(1);
    expect(summary.skippedDetails).toEqual([
      {
        path: "/wt/busy",
        reason: "A terminal, the Host itself or another worktree is in it",
      },
    ]);
  });

  it("enforces the 200-path protocol batch limit and Host/idle-days binding", () => {
    const manyRemovable = Array.from({ length: 215 }, (_, index) =>
      entry({ path: `/wt/rem-${index}`, keptBecause: null, keptReasonText: null }),
    );
    const batch = selectRemovableBatch(manyRemovable);
    expect(batch.size).toBe(MAX_MANUAL_REMOVE_PATHS);
    expect(batch.has("/wt/rem-0")).toBe(true);
    expect(batch.has("/wt/rem-199")).toBe(true);
    expect(batch.has("/wt/rem-200")).toBe(false);

    // Toggling an unselected 201st path is ignored, while deselecting an existing one works.
    const unchanged = toggleWorktreeSelection(batch, "/wt/rem-200");
    expect(unchanged.size).toBe(MAX_MANUAL_REMOVE_PATHS);
    expect(unchanged.has("/wt/rem-200")).toBe(false);
    const deselected = toggleWorktreeSelection(batch, "/wt/rem-0");
    expect(deselected.size).toBe(MAX_MANUAL_REMOVE_PATHS - 1);
    expect(deselected.has("/wt/rem-0")).toBe(false);

    // Host switch or idle-days change marks the displayed report stale for deletion.
    expect(
      isStorageReportCurrent({
        reportHostId: "srv_a",
        currentHostId: "srv_a",
        reportIdleDays: 7,
        selectedIdleDays: 7,
      }),
    ).toBe(true);
    expect(
      isStorageReportCurrent({
        reportHostId: "srv_a",
        currentHostId: "srv_b",
        reportIdleDays: 7,
        selectedIdleDays: 7,
      }),
    ).toBe(false);
    expect(
      isStorageReportCurrent({
        reportHostId: "srv_a",
        currentHostId: "srv_a",
        reportIdleDays: 7,
        selectedIdleDays: 0,
      }),
    ).toBe(false);
  });
});
