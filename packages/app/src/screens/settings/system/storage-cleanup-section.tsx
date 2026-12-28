import type {
  WorktreeStorageEntry,
  WorktreeStorageReport,
} from "@getpaseo/protocol/worktree-storage";
import { CheckSquare, Square, Trash2 } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { SettingsCard } from "@/components/settings";
import { SettingsDisclosure } from "@/components/settings/disclosure";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { readExecutionInstallation } from "@/execution-installation/policy";
import { useSettingsHostSelection } from "@/navigation/settings-presentation";
import { useHostFeature } from "@/runtime/host-features";
import { getHostRuntimeStore, useHosts, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { settingsStyles } from "@/styles/settings";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { toErrorMessage } from "@/utils/error-messages";
import { selectSystemEnvironments } from "./system-adapter-model";
import {
  IDLE_DAY_PRESETS,
  MAX_MANUAL_REMOVE_PATHS,
  basenameOfPath,
  formatFileTotal,
  formatStorageBytes,
  isStorageReportCurrent,
  partitionWorktrees,
  reconcileWorktreeSelection,
  selectRemovableBatch,
  summarizeRemoveResults,
  summarizeStorageReport,
  toggleWorktreeSelection,
  type KeptWorktreeGroup,
  type RemoveSummary,
  type StorageSummary,
} from "./storage-cleanup-model";

const CheckedIcon = withUnistyles(CheckSquare);
const UncheckedIcon = withUnistyles(Square);
const accentIconMapping = (theme: Theme) => ({ color: theme.colors.accent });
const mutedIconMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const CHECKED_STATE = { checked: true } as const;
const UNCHECKED_STATE = { checked: false } as const;

function formatEntryMeta(entry: WorktreeStorageEntry): string {
  const listed = entry.threads.filter((thread) => thread.listed).length;
  const archived = entry.threads.length - listed;
  const parts = [
    basenameOfPath(entry.repository),
    entry.branch ?? "detached",
    entry.lastUsedAt ? `last used ${entry.lastUsedAt.slice(0, 10)}` : "last use unknown",
    `${listed} active, ${archived} archived`,
  ];
  if (entry.own && entry.installed) {
    parts.push(
      `${formatStorageBytes(entry.own.bytes)} own + up to ${formatStorageBytes(entry.installed.bytes)} deps`,
    );
  }
  return parts.join(" · ");
}

function idlePresetLabel(days: number): string {
  return days === 0 ? "Any idle" : `${days}d idle`;
}

function StorageSummaryCard({
  report,
  summary,
}: {
  report: WorktreeStorageReport;
  summary: StorageSummary;
}) {
  return (
    <SettingsCard testID="system-storage-summary">
      <View style={styles.cardBody}>
        <Text style={styles.sectionHeading}>
          {summary.totalCount} worktree{summary.totalCount === 1 ? "" : "s"} scanned (
          {report.idleDays}d idle rule)
        </Text>
        <Text style={settingsStyles.rowHint}>
          Removable now: {summary.removableCount}
          {summary.removableMeasuredCount > 0
            ? ` (${formatStorageBytes(summary.removableOwnBytes)} own + up to ${formatStorageBytes(summary.removableInstalledBytes)} deps)`
            : ""}
          {" · "}Must stay: {summary.keptCount}
        </Text>
        {report.savedFiles ? (
          <>
            <Text style={settingsStyles.rowHint}>
              Saved conversations: listed{" "}
              {formatFileTotal(report.savedFiles.conversations.listedThreads)} · archived{" "}
              {formatFileTotal(report.savedFiles.conversations.archivedThreads)} · run output{" "}
              {formatFileTotal(report.savedFiles.runOutput)}
            </Text>
            <Text style={settingsStyles.rowHint}>
              Dependency folders are counted without clone deduplication; on macOS, deleting cloned
              installs or waiting on local Time Machine snapshots can reclaim less disk space than
              listed.
            </Text>
          </>
        ) : null}
        {report.stoppedEarly ? (
          <Text style={styles.warningText}>
            The scan stopped early ({report.notLookedAt.length} paths not checked). Re-run for
            complete numbers.
          </Text>
        ) : null}
        {report.unreadableRepositories.length > 0 ? (
          <Text style={styles.warningText}>
            {report.unreadableRepositories.length} repository folder
            {report.unreadableRepositories.length === 1 ? "" : "s"} could not be read and were left
            untouched.
          </Text>
        ) : null}
        {report.damagedThreadRecords > 0 ? (
          <Text style={styles.warningText}>
            {report.damagedThreadRecords} unreadable thread record
            {report.damagedThreadRecords === 1 ? "" : "s"} kept their folders protected.
          </Text>
        ) : null}
      </View>
    </SettingsCard>
  );
}

function IdlePresetButton({
  preset,
  active,
  disabled,
  onSelect,
}: {
  preset: number;
  active: boolean;
  disabled: boolean;
  onSelect: (days: number) => void;
}) {
  const handlePress = useCallback(() => onSelect(preset), [onSelect, preset]);
  return (
    <Button
      size="sm"
      variant={active ? "default" : "outline"}
      disabled={disabled}
      onPress={handlePress}
      testID={`storage-idle-preset-${preset}`}
    >
      {idlePresetLabel(preset)}
    </Button>
  );
}

function RemovableWorktreeRow({
  entry,
  checked,
  disabled,
  onToggle,
}: {
  entry: WorktreeStorageEntry;
  checked: boolean;
  disabled: boolean;
  onToggle: (path: string) => void;
}) {
  const handlePress = useCallback(() => onToggle(entry.path), [entry.path, onToggle]);
  return (
    <PressHighlight
      style={styles.worktreeRow}
      onPress={handlePress}
      disabled={disabled}
      accessibilityRole="checkbox"
      accessibilityState={checked ? CHECKED_STATE : UNCHECKED_STATE}
      testID={`storage-removable-row-${basenameOfPath(entry.path)}`}
    >
      {checked ? (
        <CheckedIcon size={ICON_SIZE.sm} uniProps={accentIconMapping} />
      ) : (
        <UncheckedIcon size={ICON_SIZE.sm} uniProps={mutedIconMapping} />
      )}
      <View style={styles.worktreeInfo}>
        <Text style={styles.worktreePath}>{entry.path}</Text>
        <Text style={settingsStyles.rowHint}>{formatEntryMeta(entry)}</Text>
      </View>
    </PressHighlight>
  );
}

function DeleteConfirmationBar({
  selectedCount,
  deleting,
  busy,
  onConfirm,
  onCancel,
}: {
  selectedCount: number;
  deleting: boolean;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <View style={styles.confirmBox} testID="storage-delete-confirm-box">
      <Text style={styles.confirmTitle}>
        Delete {selectedCount} selected worktree{selectedCount === 1 ? "" : "s"}?
      </Text>
      <Text style={settingsStyles.rowHint}>
        The Host will re-verify each folder twice under its workspace lock before running Git
        worktree remove. Git branches, saved threads, and workspace records stay intact.
      </Text>
      <View style={styles.actionRow}>
        <Button
          variant="destructive"
          leftIcon={Trash2}
          loading={deleting}
          disabled={busy}
          onPress={onConfirm}
          testID="storage-confirm-delete-button"
        >
          Confirm delete ({selectedCount})
        </Button>
        <Button
          variant="outline"
          disabled={busy}
          onPress={onCancel}
          testID="storage-cancel-delete-button"
        >
          Cancel
        </Button>
      </View>
    </View>
  );
}

function RemovableWorktreesCard({
  removable,
  selectedPaths,
  busy,
  staleRule,
  deleting,
  confirmingDelete,
  onTogglePath,
  onSelectAll,
  onClearSelection,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
}: {
  removable: readonly WorktreeStorageEntry[];
  selectedPaths: ReadonlySet<string>;
  busy: boolean;
  staleRule: boolean;
  deleting: boolean;
  confirmingDelete: boolean;
  onTogglePath: (path: string) => void;
  onSelectAll: () => void;
  onClearSelection: () => void;
  onRequestDelete: () => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
}) {
  const selectionDisabled = busy || staleRule;
  const atBatchLimit = selectedPaths.size >= MAX_MANUAL_REMOVE_PATHS;
  const selectAllLabel =
    removable.length > MAX_MANUAL_REMOVE_PATHS
      ? `Select first ${MAX_MANUAL_REMOVE_PATHS}`
      : "Select all";

  return (
    <SettingsCard testID="system-storage-removable">
      <View style={styles.cardBody}>
        <View style={styles.headerRow}>
          <Text style={styles.sectionHeading}>Removable worktrees ({removable.length})</Text>
          {removable.length > 0 ? (
            <View style={styles.inlineActions}>
              <Button
                size="sm"
                variant="ghost"
                disabled={selectionDisabled}
                onPress={onSelectAll}
                testID="storage-select-all"
              >
                {selectAllLabel}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={selectionDisabled || selectedPaths.size === 0}
                onPress={onClearSelection}
                testID="storage-clear-selection"
              >
                Clear
              </Button>
            </View>
          ) : null}
        </View>

        {staleRule ? (
          <Text style={styles.warningText} testID="storage-stale-rule-notice">
            Idle window changed since the last scan. Re-scan before selecting or deleting worktrees.
          </Text>
        ) : null}

        {removable.length > MAX_MANUAL_REMOVE_PATHS ? (
          <Text style={settingsStyles.rowHint}>
            Up to {MAX_MANUAL_REMOVE_PATHS} worktrees can be deleted per batch.
          </Text>
        ) : null}

        {removable.length === 0 ? (
          <Text style={settingsStyles.rowHint}>
            No worktrees currently meet every safety rule for deletion.
          </Text>
        ) : (
          <>
            {removable.map((entry) => {
              const checked = selectedPaths.has(entry.path);
              return (
                <RemovableWorktreeRow
                  key={entry.path}
                  entry={entry}
                  checked={checked}
                  disabled={selectionDisabled || (!checked && atBatchLimit)}
                  onToggle={onTogglePath}
                />
              );
            })}
            {confirmingDelete ? (
              <DeleteConfirmationBar
                selectedCount={selectedPaths.size}
                deleting={deleting}
                busy={selectionDisabled}
                onConfirm={onConfirmDelete}
                onCancel={onCancelDelete}
              />
            ) : (
              <View style={styles.actionRow}>
                <Button
                  variant="destructive"
                  leftIcon={Trash2}
                  disabled={selectionDisabled || selectedPaths.size === 0}
                  onPress={onRequestDelete}
                  testID="storage-delete-selected-button"
                >
                  Delete selected ({selectedPaths.size})
                </Button>
              </View>
            )}
          </>
        )}
      </View>
    </SettingsCard>
  );
}

function KeptGroupDisclosure({
  group,
  expanded,
  onToggle,
}: {
  group: KeptWorktreeGroup;
  expanded: boolean;
  onToggle: (reason: string) => void;
}) {
  const handleToggle = useCallback(() => onToggle(group.reason), [group.reason, onToggle]);
  const sizeSummary =
    group.measuredCount > 0
      ? `${group.entries.length} · ${formatStorageBytes(group.ownBytes)} own`
      : `${group.entries.length}`;
  return (
    <SettingsDisclosure
      label={group.reasonText}
      summary={sizeSummary}
      expanded={expanded}
      onToggle={handleToggle}
      testID={`storage-kept-group-${group.reason}`}
    >
      <View style={styles.keptList}>
        {group.entries.map((entry) => (
          <View key={entry.path} style={styles.keptRow}>
            <Text style={styles.worktreePath}>{entry.path}</Text>
            <Text style={settingsStyles.rowHint}>{formatEntryMeta(entry)}</Text>
          </View>
        ))}
      </View>
    </SettingsDisclosure>
  );
}

function KeptWorktreesCard({
  keptCount,
  keptGroups,
  expandedReasons,
  onToggleReason,
}: {
  keptCount: number;
  keptGroups: readonly KeptWorktreeGroup[];
  expandedReasons: ReadonlySet<string>;
  onToggleReason: (reason: string) => void;
}) {
  if (keptGroups.length === 0) return null;
  return (
    <SettingsCard testID="system-storage-kept">
      <View style={styles.cardBody}>
        <Text style={styles.sectionHeading}>Protected worktrees ({keptCount})</Text>
        <Text style={settingsStyles.rowHint}>
          These folders cannot be deleted here because they did not pass every safety rule.
        </Text>
        {keptGroups.map((group) => (
          <KeptGroupDisclosure
            key={group.reason}
            group={group}
            expanded={expandedReasons.has(group.reason)}
            onToggle={onToggleReason}
          />
        ))}
      </View>
    </SettingsCard>
  );
}

function RemovalNotice({ lastRemoval }: { lastRemoval: RemoveSummary }) {
  return (
    <View style={styles.noticeBox} testID="storage-removal-summary">
      <Text style={styles.noticeTitle}>
        Removed {lastRemoval.removedCount} worktree
        {lastRemoval.removedCount === 1 ? "" : "s"}
        {lastRemoval.skippedCount > 0 ? `, skipped ${lastRemoval.skippedCount}` : "."}
      </Text>
      {lastRemoval.skippedDetails.map((item) => (
        <Text key={item.path} style={settingsStyles.rowHint}>
          {basenameOfPath(item.path)}: {item.reason}
        </Text>
      ))}
    </View>
  );
}

/**
 * Manual Host storage inspection and owner-selected worktree cleanup.
 * Never scans in the background and never deletes anything automatically.
 */
export function StorageCleanupSection() {
  const installation = readExecutionInstallation();
  const hosts = useHosts();
  const selectedHost = useSettingsHostSelection();
  const { hostId } = selectSystemEnvironments(installation, hosts, undefined, selectedHost);
  const connected = useHostRuntimeIsConnected(hostId ?? "");
  const supported = useHostFeature(hostId, "worktreeStorage");

  const [idleDays, setIdleDays] = useState<number>(7);
  const [reportState, setReportState] = useState<{
    hostId: string;
    report: WorktreeStorageReport;
  } | null>(null);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(() => new Set());
  const [loading, setLoading] = useState<"scan" | "measure" | "delete" | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastRemoval, setLastRemoval] = useState<RemoveSummary | null>(null);
  const [expandedReasons, setExpandedReasons] = useState<Set<string>>(() => new Set());
  const requestEpochRef = useRef(0);

  // Bind every displayed report, selection, and confirmation strictly to the active Host.
  useEffect(() => {
    requestEpochRef.current += 1;
    setReportState(null);
    setSelectedPaths(new Set());
    setConfirmingDelete(false);
    setLastRemoval(null);
    setError(null);
    setLoading(null);
    setExpandedReasons(new Set());
  }, [hostId]);

  const report = reportState && reportState.hostId === hostId ? reportState.report : null;
  const reportCurrent = isStorageReportCurrent({
    reportHostId: reportState?.hostId ?? null,
    currentHostId: hostId ?? null,
    reportIdleDays: report?.idleDays ?? null,
    selectedIdleDays: idleDays,
  });
  const staleRule = report !== null && !reportCurrent;

  const partitioned = useMemo(
    () => (report ? partitionWorktrees(report.worktrees) : null),
    [report],
  );
  const summary = useMemo(() => (report ? summarizeStorageReport(report) : null), [report]);

  const handleSelectIdleDays = useCallback((nextIdleDays: number) => {
    setIdleDays(nextIdleDays);
    setSelectedPaths(new Set());
    setConfirmingDelete(false);
    setLastRemoval(null);
  }, []);

  const runScan = useCallback(
    async (measure: boolean) => {
      if (!hostId) return;
      const targetHostId = hostId;
      const targetIdleDays = idleDays;
      const client = getHostRuntimeStore().getClient(targetHostId);
      if (!client) {
        setError("Reconnect this Host before scanning storage.");
        return;
      }
      const epoch = requestEpochRef.current + 1;
      requestEpochRef.current = epoch;
      setLoading(measure ? "measure" : "scan");
      setError(null);
      setConfirmingDelete(false);
      try {
        const response = await client.getWorktreeStorageReport({
          measure,
          idleDays: targetIdleDays,
        });
        if (requestEpochRef.current !== epoch) return;
        if (response.code || response.error || !response.report) {
          setError(response.error ?? "The Host could not produce a storage report.");
          return;
        }
        const nextReport = response.report;
        setReportState({ hostId: targetHostId, report: nextReport });
        const { removable } = partitionWorktrees(nextReport.worktrees);
        setSelectedPaths((current) => reconcileWorktreeSelection(current, removable));
      } catch (scanError) {
        if (requestEpochRef.current !== epoch) return;
        setError(toErrorMessage(scanError));
      } finally {
        if (requestEpochRef.current === epoch) {
          setLoading(null);
        }
      }
    },
    [hostId, idleDays],
  );

  const togglePath = useCallback((path: string) => {
    setConfirmingDelete(false);
    setSelectedPaths((current) => toggleWorktreeSelection(current, path));
  }, []);

  const selectAllRemovable = useCallback(() => {
    if (!partitioned) return;
    setConfirmingDelete(false);
    setSelectedPaths(selectRemovableBatch(partitioned.removable));
  }, [partitioned]);

  const clearSelection = useCallback(() => {
    setConfirmingDelete(false);
    setSelectedPaths(new Set());
  }, []);

  const toggleReason = useCallback((reason: string) => {
    setExpandedReasons((current) => {
      const next = new Set(current);
      if (next.has(reason)) next.delete(reason);
      else next.add(reason);
      return next;
    });
  }, []);

  const confirmDeleteSelected = useCallback(async () => {
    if (!hostId || !reportState || !reportCurrent || selectedPaths.size === 0) return;
    const targetHostId = reportState.hostId;
    if (targetHostId !== hostId) return;
    const targetIdleDays = reportState.report.idleDays;
    const shouldMeasure = Boolean(reportState.report.sizes);
    const pathsToDelete = [...selectedPaths].slice(0, MAX_MANUAL_REMOVE_PATHS);
    const client = getHostRuntimeStore().getClient(targetHostId);
    if (!client) {
      setError("Reconnect this Host before deleting selected worktrees.");
      return;
    }
    const epoch = requestEpochRef.current + 1;
    requestEpochRef.current = epoch;
    setLoading("delete");
    setError(null);
    setConfirmingDelete(false);
    try {
      const response = await client.removeWorktreeStorage({
        paths: pathsToDelete,
        idleDays: targetIdleDays,
        acknowledged: true,
      });
      if (requestEpochRef.current !== epoch) return;
      if (response.code || response.error) {
        setError(response.error ?? "The Host refused to remove the selected worktrees.");
        return;
      }
      setLastRemoval(summarizeRemoveResults(response.results));
      setSelectedPaths(new Set());
      const refreshed = await client.getWorktreeStorageReport({
        measure: shouldMeasure,
        idleDays: targetIdleDays,
      });
      if (requestEpochRef.current !== epoch) return;
      if (!refreshed.code && !refreshed.error && refreshed.report) {
        setReportState({ hostId: targetHostId, report: refreshed.report });
      }
    } catch (deleteError) {
      if (requestEpochRef.current !== epoch) return;
      setError(toErrorMessage(deleteError));
    } finally {
      if (requestEpochRef.current === epoch) {
        setLoading(null);
      }
    }
  }, [hostId, reportCurrent, reportState, selectedPaths]);

  const handleQuickScan = useCallback(() => {
    void runScan(false);
  }, [runScan]);

  const handleMeasuredScan = useCallback(() => {
    void runScan(true);
  }, [runScan]);

  const handleRequestDelete = useCallback(() => {
    setConfirmingDelete(true);
  }, []);

  const handleCancelDelete = useCallback(() => {
    setConfirmingDelete(false);
  }, []);

  const handleConfirmDelete = useCallback(() => {
    void confirmDeleteSelected();
  }, [confirmDeleteSelected]);

  if (!hostId) {
    return (
      <SettingsSection title="Storage" testID="system-storage-section">
        <Text style={settingsStyles.rowHint}>
          Add a Host from the sidebar More menu to inspect worktree storage.
        </Text>
      </SettingsSection>
    );
  }

  if (!connected) {
    return (
      <SettingsSection title="Storage" testID="system-storage-section">
        <Text style={settingsStyles.rowHint}>
          Reconnect this Host to scan worktrees and choose what to delete.
        </Text>
      </SettingsSection>
    );
  }

  if (!supported) {
    return (
      <SettingsSection title="Storage" testID="system-storage-section">
        <Text style={settingsStyles.rowHint}>
          Manual storage cleanup requires a newer Host and your own signed-in app connection.
        </Text>
      </SettingsSection>
    );
  }

  const busy = loading !== null;

  return (
    <SettingsSection title="Storage" testID="system-storage-section">
      <SettingsCard testID="system-storage-controls">
        <View style={styles.cardBody}>
          <Text style={settingsStyles.rowHint}>
            Automatic worktree deletion stays off. Scan on demand to see which merged, clean Vorteo
            worktrees can be removed, then choose and confirm the ones you want deleted. Git
            branches, threads, and workspace records stay untouched.
          </Text>

          <View style={styles.presetRow}>
            {IDLE_DAY_PRESETS.map((preset) => (
              <IdlePresetButton
                key={preset}
                preset={preset}
                active={idleDays === preset}
                disabled={busy}
                onSelect={handleSelectIdleDays}
              />
            ))}
          </View>

          <View style={styles.actionRow}>
            <Button
              variant="default"
              loading={loading === "scan"}
              disabled={busy}
              onPress={handleQuickScan}
              testID="storage-scan-button"
            >
              Scan worktrees
            </Button>
            <Button
              variant="outline"
              loading={loading === "measure"}
              disabled={busy}
              onPress={handleMeasuredScan}
              testID="storage-measure-button"
            >
              Scan with disk sizes
            </Button>
          </View>

          {error ? (
            <Text style={styles.errorText} testID="storage-error-text">
              {error}
            </Text>
          ) : null}

          {lastRemoval ? <RemovalNotice lastRemoval={lastRemoval} /> : null}
        </View>
      </SettingsCard>

      {report && summary && partitioned ? (
        <>
          <StorageSummaryCard report={report} summary={summary} />
          <RemovableWorktreesCard
            removable={partitioned.removable}
            selectedPaths={selectedPaths}
            busy={busy}
            staleRule={staleRule}
            deleting={loading === "delete"}
            confirmingDelete={confirmingDelete}
            onTogglePath={togglePath}
            onSelectAll={selectAllRemovable}
            onClearSelection={clearSelection}
            onRequestDelete={handleRequestDelete}
            onCancelDelete={handleCancelDelete}
            onConfirmDelete={handleConfirmDelete}
          />
          <KeptWorktreesCard
            keptCount={summary.keptCount}
            keptGroups={partitioned.keptGroups}
            expandedReasons={expandedReasons}
            onToggleReason={toggleReason}
          />
        </>
      ) : null}
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  cardBody: {
    padding: theme.spacing[4],
    gap: theme.spacing[3],
  },
  presetRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  actionRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
    alignItems: "center",
  },
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  inlineActions: {
    flexDirection: "row",
    gap: theme.spacing[1],
  },
  sectionHeading: {
    fontSize: theme.fontSize.sm,
    fontWeight: "600",
    color: theme.colors.foreground,
  },
  worktreeRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[2],
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  worktreeInfo: {
    flex: 1,
    gap: theme.spacing[1],
  },
  worktreePath: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.mono,
  },
  keptList: {
    gap: theme.spacing[2],
    paddingTop: theme.spacing[2],
  },
  keptRow: {
    gap: theme.spacing[1],
    paddingVertical: theme.spacing[1],
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  confirmBox: {
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.destructive,
    gap: theme.spacing[2],
  },
  confirmTitle: {
    fontSize: theme.fontSize.sm,
    fontWeight: "600",
    color: theme.colors.destructive,
  },
  noticeBox: {
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    gap: theme.spacing[1],
  },
  noticeTitle: {
    fontSize: theme.fontSize.sm,
    fontWeight: "600",
    color: theme.colors.foreground,
  },
  errorText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.destructive,
  },
  warningText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.statusWarning,
  },
}));
