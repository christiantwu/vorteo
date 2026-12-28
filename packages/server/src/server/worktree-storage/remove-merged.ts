import { realpath } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "pino";

import type { TerminalManager } from "../../terminal/terminal-manager.js";
import { unlessStopped, withTimeout } from "../../utils/promise-timeout.js";
import { samePaths } from "../../utils/worktree.js";
import type { AgentManager } from "../agent/agent-manager.js";
import type { AgentStorage } from "../agent/agent-storage.js";
import { withWorkspaceLocks, type WorkspaceLifecycleLock } from "../workspace-lifecycle/lock.js";
import type {
  FileBackedProjectRegistry,
  FileBackedWorkspaceRegistry,
} from "../workspace-registry.js";
import {
  examinePlace,
  examineWorktree,
  KEEP_REASON_TEXT,
  readRepository,
  readSurroundings,
  type Examined,
  type KeepReason,
  type KeepRules,
  type RepositoryWorktrees,
  type Surroundings,
  type WorktreeFacts,
} from "./examine.js";
import { readStorageReport, type StorageReport } from "./report.js";
import { openRemovals } from "./set-aside.js";
import { noteTerminalUse } from "./terminal-use.js";
import { placeOfThread, readSavedThreads, type ThreadPlace } from "./threads.js";

// Removes worktrees whose work is on the remote main branch, once nothing in them is unsaved, no
// listed thread or open workspace uses them and they were idle for some days. The branch stays,
// and no thread or workspace record changes. Whatever cannot be read keeps the worktree.

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** Also the wait before the first look, which gives restart recovery time to pick work up. */
const LOOK_EVERY_MS = 60 * MINUTE_MS;
/** A shutdown does not wait longer than this for a removal that had already begun. */
const STOP_TIMEOUT_MS = 5_000;
const DEFAULT_MANUAL_IDLE_DAYS = 7;
const MAX_IDLE_DAYS = 3_650;
const REPORT_TIMEOUT_MS = 30_000;
const MEASURED_REPORT_TIMEOUT_MS = 90_000;

export interface ManualWorktreeRemoveResult {
  path: string;
  removed: boolean;
  keptBecause: KeepReason | null;
  reason: string | null;
}

export type ManualWorktreeRemoveOutcome =
  | { kind: "done"; results: ManualWorktreeRemoveResult[] }
  | { kind: "refused"; reason: string };

function normalizeIdleDays(value: number | undefined): number {
  if (value === undefined) return DEFAULT_MANUAL_IDLE_DAYS;
  if (!Number.isFinite(value) || value < 0 || value > MAX_IDLE_DAYS) {
    throw new Error(`idleDays must be a finite number between 0 and ${MAX_IDLE_DAYS}`);
  }
  return value;
}

export interface MergedWorktreesOptions {
  /** Null or absent turns this off. */
  idleDays: number | null | undefined;
  paseoHome: string;
  /** This installation's server ID, which it writes into every worktree it makes. */
  hostId: string;
  projects: Pick<FileBackedProjectRegistry, "list" | "loadedCleanly">;
  workspaces: Pick<FileBackedWorkspaceRegistry, "list" | "loadedCleanly">;
  workspaceLock: WorkspaceLifecycleLock;
  agentStorage: Pick<AgentStorage, "list">;
  agentManager: Pick<AgentManager, "listAgents" | "isRestartDraining">;
  terminals: Pick<
    TerminalManager,
    "listDirectories" | "getUnavailableError" | "subscribeTerminalsChanged"
  >;
  onRemoved(path: string): void;
  logger: Pick<Logger, "info" | "warn">;
  now?: () => number;
}

export interface MergedWorktrees {
  /** Brings back what a crash cut off. While this is off, only a worktree that is still whole. */
  start(): void;
  /** One look at every worktree. Returns the paths it removed. */
  look(): Promise<string[]>;
  /** On-demand read-only storage report using this Host's live threads and terminals. */
  report(options?: {
    measure?: boolean;
    idleDays?: number;
    stop?: AbortSignal;
  }): Promise<StorageReport>;
  /** Explicitly removes only the owner-selected paths that still pass every safety check. */
  removeSelected(options: {
    paths: readonly string[];
    idleDays?: number;
  }): Promise<ManualWorktreeRemoveOutcome>;
  /** Begins no removal from here on, and waits a moment for one already under way. */
  stop(): Promise<void>;
}

export function openMergedWorktrees(options: MergedWorktreesOptions): MergedWorktrees {
  const { idleDays, paseoHome, hostId, agentManager, logger, now = Date.now } = options;
  const enabled = typeof idleDays === "number";
  const removals = openRemovals(paseoHome, logger);
  const stopped = new AbortController();
  const stop = stopped.signal;
  let started = false;
  let timer: NodeJS.Timeout | null = null;
  let unsubscribe = () => {};
  let tail: Promise<void> = Promise.resolve();
  let lookRunning: Promise<string[]> | null = null;

  const mayRemove = () => !stop.aborted && !agentManager.isRestartDraining();
  const isFree = (examined: Examined | null) => examined?.reason === null && mayRemove();
  const rulesFor = (days: number | null | undefined, onlyIfItCouldGo = true): KeepRules => ({
    now: now(),
    idleMs: (days ?? Infinity) * DAY_MS,
    onlyIfItCouldGo,
    stop,
  });
  const rules = (): KeepRules => rulesFor(idleDays, true);

  /** Everybody a worktree could belong to, at this moment. */
  async function readNow(): Promise<Surroundings> {
    const unavailable = options.terminals.getUnavailableError?.();
    if (unavailable) throw unavailable;
    // After a failed read both lists look empty, as if nothing were open or protected.
    for (const list of [options.projects, options.workspaces]) {
      if (!(await list.loadedCleanly()))
        throw new Error("The saved projects or workspaces could not be read");
    }
    const [saved, stored, workspaces, projects] = await Promise.all([
      readSavedThreads(join(paseoHome, "agents"), stop),
      options.agentStorage.list(),
      options.workspaces.list(),
      options.projects.list(),
    ]);
    return readSurroundings(
      {
        paseoHome,
        hostId,
        projectRoots: projects
          .filter((project) => project.kind === "git" && !project.archivedAt)
          .map((project) => project.rootPath),
        // Both, because the daemon may hold a change that is not saved yet. The stricter one wins.
        threads: [...stored.map(placeOfThread), ...saved.records.map(placeOfThread), ...loaded()],
        damaged: saved.damaged,
        workspaces,
        foldersInUse: [...options.terminals.listDirectories(), process.cwd(), import.meta.dirname],
      },
      stop,
    );
  }

  /** A loaded thread counts as listed, whatever its record says. */
  function loaded(): ThreadPlace[] {
    return agentManager.listAgents({ includeInternal: true }).map((agent) => ({
      id: agent.id,
      title: null,
      cwd: agent.cwd,
      workspaceId: agent.workspaceId,
      listed: true,
      unfinished: agent.lifecycle !== "idle",
      factory: false,
      lastUsedAt: now(),
    }));
  }

  /** Reads Git and everybody's records anew. Null when Git no longer lists the worktree. */
  async function lookAgain(
    how: typeof examinePlace,
    root: string,
    path: string,
    activeRules: () => KeepRules,
    movedFrom?: string,
  ): Promise<Examined | null> {
    const repository = await readRepository(root, stop);
    const worktree = repository.worktrees.find((candidate) => samePaths(candidate.path, path));
    if (!worktree) return null;
    return how({ ...worktree, movedFrom }, repository, await readNow(), activeRules());
  }

  /**
   * Checks everything again and removes the worktree, holding the lock of every workspace that was
   * ever opened on it. Restoring one comes first and keeps the folder, or waits until it is gone.
   */
  async function removeIfStillFree(
    { primary, remoteMain }: RepositoryWorktrees,
    { path, workspaces }: WorktreeFacts,
    activeRules: () => KeepRules = rules,
    effectiveIdleDays: number | null | undefined = idleDays,
    manual = false,
  ): Promise<boolean> {
    const workspaceIds = workspaces.map((workspace) => workspace.workspaceId);
    return withWorkspaceLocks(options.workspaceLock, workspaceIds, async () => {
      // Somebody may have come while this read the files or waited for the locks.
      if (!isFree(await lookAgain(examinePlace, primary, path, activeRules))) return false;
      const removal = await removals.setAside(primary, path);
      const lookAside = () => lookAgain(examineWorktree, primary, removal.aside, activeRules, path);
      let free: WorktreeFacts | null = null;
      try {
        // All of it twice. A process that still has the folder open may write while the first one
        // reads, and Git deletes right after the second.
        const last = isFree(await lookAside()) ? await lookAside() : null;
        if (last && isFree(last)) free = last.facts;
      } finally {
        if (!free) await removals.putBack(removal);
      }
      if (!free) return false;
      await removals.finish(removal);
      logRemoval(path, free, remoteMain, effectiveIdleDays, manual);
      options.onRemoved(path);
      return true;
    });
  }

  function logRemoval(
    path: string,
    facts: WorktreeFacts,
    mergedInto: string | null,
    effectiveIdleDays: number | null | undefined,
    manual: boolean,
  ) {
    logger.info(
      {
        path,
        branch: facts.branch,
        head: facts.head,
        mergedInto,
        lastUsedAt: facts.lastUsedAt === null ? null : new Date(facts.lastUsedAt).toISOString(),
        idleDays: effectiveIdleDays,
        manual,
        archivedThreads: [...new Set(facts.threads.map((thread) => thread.id))],
        archivedWorkspaces: facts.workspaces.map((workspace) => workspace.workspaceId),
        checked: "made by Vorteo, every commit merged, nothing unsaved, nobody in it, idle",
      },
      manual
        ? "Removed an owner-selected merged worktree and kept its branch"
        : "Removed a merged worktree and kept its branch",
    );
  }

  async function lookAtRepository(
    root: string,
    seen: Set<string>,
    removed: string[],
  ): Promise<void> {
    const repository = await readRepository(root, stop);
    if (seen.has(repository.commonDir)) return;
    seen.add(repository.commonDir);
    const surroundings = await readNow();
    for (const worktree of repository.worktrees) {
      if (!mayRemove()) return;
      try {
        const examined = await examineWorktree(worktree, repository, surroundings, rules());
        if (isFree(examined) && (await removeIfStillFree(repository, examined.facts)))
          removed.push(worktree.path);
      } catch (error) {
        logger.warn({ err: error, path: worktree.path }, "A merged worktree was not removed");
      }
    }
  }

  async function lookAtAll(): Promise<string[]> {
    if (!enabled) return [];
    await removals.recover({ halfDeleted: true });
    for (const folder of options.terminals.listDirectories()) await seeTerminal(folder);
    const removed: string[] = [];
    const seen = new Set<string>();
    for (const root of (await readNow()).projectRoots) {
      await lookAtRepository(root, seen, removed).catch((error: unknown) =>
        logger.warn({ err: error, root }, "A project's worktrees could not be read"),
      );
    }
    return removed;
  }

  const terminalsSeen = new Map<string, number>();
  /** A terminal that was closed counts as use too. A busy one reports changes all the time. */
  async function seeTerminal(folder: string): Promise<void> {
    if (now() - (terminalsSeen.get(folder) ?? 0) < MINUTE_MS) return;
    terminalsSeen.set(folder, now());
    await noteTerminalUse(folder, now()).catch((error: unknown) =>
      logger.warn({ err: error, folder }, "The use of a terminal could not be noted"),
    );
  }

  async function buildReport(input?: {
    measure?: boolean;
    idleDays?: number;
    stop?: AbortSignal;
  }): Promise<StorageReport> {
    const measure = input?.measure === true;
    const targetIdleDays = normalizeIdleDays(input?.idleDays);
    const timeoutSignal = AbortSignal.timeout(
      measure ? MEASURED_REPORT_TIMEOUT_MS : REPORT_TIMEOUT_MS,
    );
    const signals = input?.stop ? [stop, timeoutSignal, input.stop] : [stop, timeoutSignal];
    const reportStop = AbortSignal.any(signals);
    reportStop.throwIfAborted();
    const unavailable = options.terminals.getUnavailableError?.();
    if (unavailable) throw unavailable;
    for (const list of [options.projects, options.workspaces]) {
      if (!(await unlessStopped(list.loadedCleanly(), reportStop))) {
        throw new Error("The saved projects or workspaces could not be read");
      }
    }
    const [stored, workspaces, projects] = await unlessStopped(
      Promise.all([
        options.agentStorage.list(),
        options.workspaces.list(),
        options.projects.list(),
      ]),
      reportStop,
    );
    return readStorageReport({
      paseoHome,
      hostId,
      projectRoots: projects
        .filter((project) => project.kind === "git" && !project.archivedAt)
        .map((project) => project.rootPath),
      workspaces,
      foldersInUse: [...options.terminals.listDirectories(), process.cwd(), import.meta.dirname],
      extraThreads: [...stored.map(placeOfThread), ...loaded()],
      idleDays: targetIdleDays,
      measure,
      stop: reportStop,
      now: now(),
    });
  }

  async function removeOneSelected(
    targetPath: string,
    repositories: readonly RepositoryWorktrees[],
    surroundings: Surroundings,
    targetIdleDays: number,
    manualRules: () => KeepRules,
    manualRemovalRules: () => KeepRules,
    seenMatchedPaths: Set<string>,
  ): Promise<ManualWorktreeRemoveResult | null> {
    if (!mayRemove()) {
      return {
        path: targetPath,
        removed: false,
        keptBecause: "in-use",
        reason: "The Host began restarting or shutting down before this worktree was removed.",
      };
    }

    const resolvedTarget = await realpath(targetPath).catch(() => null);
    let matched: {
      repository: RepositoryWorktrees;
      worktree: RepositoryWorktrees["worktrees"][number];
    } | null = null;
    for (const repository of repositories) {
      const found = repository.worktrees.find(
        (candidate) =>
          samePaths(candidate.path, targetPath) ||
          (resolvedTarget !== null && samePaths(candidate.path, resolvedTarget)),
      );
      if (found) {
        matched = { repository, worktree: found };
        break;
      }
    }
    if (!matched) {
      return {
        path: targetPath,
        removed: false,
        keptBecause: "not-vorteo-made",
        reason: "This path is not a registered project worktree on this Host.",
      };
    }
    if (seenMatchedPaths.has(matched.worktree.path)) return null;
    seenMatchedPaths.add(matched.worktree.path);

    try {
      const examined = await examineWorktree(
        matched.worktree,
        matched.repository,
        surroundings,
        manualRules(),
      );
      if (examined.reason !== null) {
        return {
          path: targetPath,
          removed: false,
          keptBecause: examined.reason,
          reason: KEEP_REASON_TEXT[examined.reason],
        };
      }
      const removed = await removeIfStillFree(
        matched.repository,
        examined.facts,
        manualRemovalRules,
        targetIdleDays,
        true,
      );
      if (removed) {
        return { path: targetPath, removed: true, keptBecause: null, reason: null };
      }
      const rechecked = await lookAgain(
        examineWorktree,
        matched.repository.primary,
        matched.worktree.path,
        manualRules,
      ).catch(() => null);
      const keptBecause = rechecked?.reason ?? "in-use";
      return {
        path: targetPath,
        removed: false,
        keptBecause,
        reason: rechecked?.reason
          ? KEEP_REASON_TEXT[rechecked.reason]
          : "This worktree changed or became active before it could be removed.",
      };
    } catch (error) {
      logger.warn({ err: error, path: targetPath }, "A selected worktree was not removed");
      return {
        path: targetPath,
        removed: false,
        keptBecause: "unknown",
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async function removeSelectedWorktrees(input: {
    paths: readonly string[];
    idleDays?: number;
  }): Promise<ManualWorktreeRemoveOutcome> {
    const targetIdleDays = normalizeIdleDays(input.idleDays);
    if (!mayRemove()) {
      return {
        kind: "refused",
        reason: "Cannot remove worktrees while the Host is restarting or shutting down.",
      };
    }
    await removals.recover({ halfDeleted: false });
    const surroundings = await readNow();
    const repositories: RepositoryWorktrees[] = [];
    const seenCommon = new Set<string>();
    for (const root of surroundings.projectRoots) {
      const repository = await readRepository(root, stop).catch((error: unknown) => {
        logger.warn({ err: error, root }, "A project's worktrees could not be read");
        return null;
      });
      if (!repository || seenCommon.has(repository.commonDir)) continue;
      seenCommon.add(repository.commonDir);
      repositories.push(repository);
    }

    const manualRules = () => rulesFor(targetIdleDays, false);
    const manualRemovalRules = () => rulesFor(targetIdleDays, true);
    const results: ManualWorktreeRemoveResult[] = [];
    const seenRequested: string[] = [];
    const seenMatchedPaths = new Set<string>();

    for (const rawPath of input.paths) {
      // Preserve exact path bytes (including significant leading/trailing whitespace).
      if (!rawPath || seenRequested.some((existing) => samePaths(existing, rawPath))) {
        continue;
      }
      seenRequested.push(rawPath);
      const result = await removeOneSelected(
        rawPath,
        repositories,
        surroundings,
        targetIdleDays,
        manualRules,
        manualRemovalRules,
        seenMatchedPaths,
      );
      if (result) results.push(result);
    }

    return { kind: "done", results };
  }

  /** Serializes destructive worktree operations so background looks and manual removals never race. */
  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = tail.then(work, work);
    tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /** One background look at a time, serialized with manual removals. */
  function runLook(work: () => Promise<string[]>): Promise<string[]> {
    lookRunning ??= enqueue(work).finally(() => {
      lookRunning = null;
    });
    return lookRunning;
  }

  function runQuietly(work: () => Promise<string[]>): void {
    runLook(work).catch((error: unknown) =>
      logger.warn({ err: error }, "Could not look for merged worktrees"),
    );
  }

  return {
    look: () => runLook(lookAtAll),
    report: (reportOptions) => buildReport(reportOptions),
    removeSelected: (removeOptions) => enqueue(() => removeSelectedWorktrees(removeOptions)),
    start() {
      if (stop.aborted || started) return;
      started = true;
      runQuietly(async () => {
        await removals.recover({ halfDeleted: enabled });
        return [];
      });
      // Always track terminal usage so recently closed terminals stay protected in manual cleanup.
      unsubscribe = options.terminals.subscribeTerminalsChanged(({ cwd }) => void seeTerminal(cwd));
      if (!enabled) return;
      timer = setInterval(() => runQuietly(lookAtAll), LOOK_EVERY_MS);
      timer.unref();
    },
    async stop() {
      stopped.abort();
      unsubscribe();
      if (timer) clearInterval(timer);
      const message = "A look for merged worktrees was still under way";
      await withTimeout(tail, STOP_TIMEOUT_MS, message).catch((error: unknown) =>
        logger.warn({ err: error }, "Stopped without waiting for merged worktrees"),
      );
    },
  };
}
