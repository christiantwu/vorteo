import type {
  WorktreeStorageEntry,
  WorktreeStorageFileTotal,
  WorktreeStorageRemoveResult,
  WorktreeStorageReport,
} from "@getpaseo/protocol/worktree-storage";

export const IDLE_DAY_PRESETS = [0, 3, 7, 30] as const;
/** Matches the protocol ceiling on `worktree.storage.remove.request.paths`. */
export const MAX_MANUAL_REMOVE_PATHS = 200;

export interface KeptWorktreeGroup {
  reason: string;
  reasonText: string;
  entries: WorktreeStorageEntry[];
  ownBytes: number;
  installedBytes: number;
  measuredCount: number;
}

export interface PartitionedWorktrees {
  removable: WorktreeStorageEntry[];
  kept: WorktreeStorageEntry[];
  keptGroups: KeptWorktreeGroup[];
}

export interface StorageSummary {
  totalCount: number;
  removableCount: number;
  keptCount: number;
  removableOwnBytes: number;
  removableInstalledBytes: number;
  removableMeasuredCount: number;
  totalOwnBytes: number;
  totalInstalledBytes: number;
  totalMeasuredCount: number;
  savedConversationsBytes: number | null;
  savedRunOutputBytes: number | null;
}

export interface RemoveSummary {
  removedCount: number;
  skippedCount: number;
  skippedDetails: Array<{ path: string; reason: string }>;
}

export function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  const digits = unit === 0 || value >= 100 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

export function formatFileTotal(total: WorktreeStorageFileTotal): string {
  return `${formatStorageBytes(total.bytes)} (${total.files.toLocaleString("en-US")} files)`;
}

export function basenameOfPath(fullPath: string): string {
  const trimmed = fullPath.replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return index >= 0 ? trimmed.slice(index + 1) : trimmed;
}

export function partitionWorktrees(
  worktrees: readonly WorktreeStorageEntry[],
): PartitionedWorktrees {
  const removable: WorktreeStorageEntry[] = [];
  const kept: WorktreeStorageEntry[] = [];
  const grouped = new Map<string, KeptWorktreeGroup>();

  for (const entry of worktrees) {
    if (entry.keptBecause === null) {
      removable.push(entry);
      continue;
    }
    kept.push(entry);
    let group = grouped.get(entry.keptBecause);
    if (!group) {
      group = {
        reason: entry.keptBecause,
        reasonText: entry.keptReasonText ?? entry.keptBecause,
        entries: [],
        ownBytes: 0,
        installedBytes: 0,
        measuredCount: 0,
      };
      grouped.set(entry.keptBecause, group);
    }
    group.entries.push(entry);
    if (entry.own && entry.installed) {
      group.measuredCount += 1;
      group.ownBytes += entry.own.bytes;
      group.installedBytes += entry.installed.bytes;
    }
  }

  const keptGroups = [...grouped.values()].toSorted(
    (left, right) => right.entries.length - left.entries.length,
  );
  return { removable, kept, keptGroups };
}

export function summarizeStorageReport(report: WorktreeStorageReport): StorageSummary {
  let removableCount = 0;
  let removableOwnBytes = 0;
  let removableInstalledBytes = 0;
  let removableMeasuredCount = 0;
  let totalOwnBytes = 0;
  let totalInstalledBytes = 0;
  let totalMeasuredCount = 0;

  for (const entry of report.worktrees) {
    const measured = Boolean(entry.own && entry.installed);
    if (measured) {
      totalMeasuredCount += 1;
      totalOwnBytes += entry.own!.bytes;
      totalInstalledBytes += entry.installed!.bytes;
    }
    if (entry.keptBecause === null) {
      removableCount += 1;
      if (measured) {
        removableMeasuredCount += 1;
        removableOwnBytes += entry.own!.bytes;
        removableInstalledBytes += entry.installed!.bytes;
      }
    }
  }

  const savedConversationsBytes = report.savedFiles
    ? report.savedFiles.conversations.listedThreads.bytes +
      report.savedFiles.conversations.archivedThreads.bytes +
      report.savedFiles.conversations.noThread.bytes
    : null;

  return {
    totalCount: report.worktrees.length,
    removableCount,
    keptCount: report.worktrees.length - removableCount,
    removableOwnBytes,
    removableInstalledBytes,
    removableMeasuredCount,
    totalOwnBytes,
    totalInstalledBytes,
    totalMeasuredCount,
    savedConversationsBytes,
    savedRunOutputBytes: report.savedFiles ? report.savedFiles.runOutput.bytes : null,
  };
}

export function reconcileWorktreeSelection(
  selected: ReadonlySet<string>,
  removable: readonly WorktreeStorageEntry[],
): Set<string> {
  const allowed = new Set(removable.map((entry) => entry.path));
  const next = new Set<string>();
  for (const path of selected) {
    if (allowed.has(path)) {
      next.add(path);
      if (next.size >= MAX_MANUAL_REMOVE_PATHS) break;
    }
  }
  return next;
}

/** Selects up to the protocol batch limit (200) of removable worktrees. */
export function selectRemovableBatch(removable: readonly WorktreeStorageEntry[]): Set<string> {
  return new Set(removable.slice(0, MAX_MANUAL_REMOVE_PATHS).map((entry) => entry.path));
}

/** Toggles one path in the selection while enforcing the 200-path protocol batch limit. */
export function toggleWorktreeSelection(selected: ReadonlySet<string>, path: string): Set<string> {
  const next = new Set(selected);
  if (next.has(path)) {
    next.delete(path);
    return next;
  }
  if (next.size >= MAX_MANUAL_REMOVE_PATHS) return next;
  next.add(path);
  return next;
}

/**
 * Returns true only when the displayed report still belongs to the currently selected Host and
 * matches the currently chosen idle-days rule.
 */
export function isStorageReportCurrent(input: {
  reportHostId: string | null;
  currentHostId: string | null;
  reportIdleDays: number | null;
  selectedIdleDays: number;
}): boolean {
  return (
    input.reportHostId !== null &&
    input.currentHostId !== null &&
    input.reportHostId === input.currentHostId &&
    input.reportIdleDays === input.selectedIdleDays
  );
}

export function summarizeRemoveResults(
  results: readonly WorktreeStorageRemoveResult[],
): RemoveSummary {
  let removedCount = 0;
  const skippedDetails: Array<{ path: string; reason: string }> = [];
  for (const result of results) {
    if (result.removed) {
      removedCount += 1;
    } else {
      skippedDetails.push({
        path: result.path,
        reason: result.reason ?? result.keptBecause ?? "Skipped by Host safety check.",
      });
    }
  }
  return {
    removedCount,
    skippedCount: skippedDetails.length,
    skippedDetails,
  };
}
