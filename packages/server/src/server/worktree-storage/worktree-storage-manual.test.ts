import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, describe, expect, it } from "vitest";

import { lockVorteoWorktree } from "../../utils/worktree.js";
import { writePaseoWorktreeMetadata } from "../../utils/worktree-metadata.js";
import type { SessionOutboundMessage } from "../messages.js";
import { WorktreeStorageSession } from "../session/worktree-storage-session.js";
import { createWorkspaceLifecycleLock } from "../workspace-lifecycle/lock.js";
import { openMergedWorktrees } from "./remove-merged.js";

const DAY_MS = 24 * 60 * 60_000;
const HOST_ID = "srv_test_storage_manual";
const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  }).trim();
}

async function setupRepo() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "vorteo-storage-manual-")));
  tempDirs.push(root);
  const paseoHome = join(root, "home");
  const bare = join(root, "remote.git");
  const main = join(root, "repo");
  const mergedWt = join(root, "wt-merged");
  const unmergedWt = join(root, "wt-unmerged");
  const dirtyWt = join(root, "wt-dirty");
  const foreignWt = join(root, "wt-foreign");

  await mkdir(join(paseoHome, "agents"), { recursive: true });
  git(root, "init", "--bare", bare);
  git(root, "clone", bare, main);
  git(main, "checkout", "-b", "main");
  await writeFile(join(main, "README.md"), "hello\n");
  git(main, "add", "README.md");
  git(main, "commit", "-m", "initial");
  git(main, "push", "-u", "origin", "main");
  git(main, "remote", "set-head", "origin", "main");

  // 1) Clean merged Vorteo worktree (removable after idleDays)
  git(main, "worktree", "add", "-b", "feat/merged", mergedWt, "origin/main");
  await writePaseoWorktreeMetadata(mergedWt, {
    baseRefName: "main",
    madeBy: HOST_ID,
  });
  await lockVorteoWorktree(main, mergedWt);

  // 2) Unmerged Vorteo worktree (must stay)
  git(main, "worktree", "add", "-b", "feat/unmerged", unmergedWt, "origin/main");
  await writeFile(join(unmergedWt, "unmerged.txt"), "ahead\n");
  git(unmergedWt, "add", "unmerged.txt");
  git(unmergedWt, "commit", "-m", "unmerged commit");
  await writePaseoWorktreeMetadata(unmergedWt, {
    baseRefName: "main",
    madeBy: HOST_ID,
  });
  await lockVorteoWorktree(main, unmergedWt);

  // 3) Dirty Vorteo worktree (must stay)
  git(main, "worktree", "add", "-b", "feat/dirty", dirtyWt, "origin/main");
  await writeFile(join(dirtyWt, "scratch.txt"), "unsaved\n");
  await writePaseoWorktreeMetadata(dirtyWt, {
    baseRefName: "main",
    madeBy: HOST_ID,
  });
  await lockVorteoWorktree(main, dirtyWt);

  // 4) Non-Vorteo worktree without host metadata (must stay)
  git(main, "worktree", "add", "-b", "feat/foreign", foreignWt, "origin/main");

  return { root, paseoHome, main, mergedWt, unmergedWt, dirtyWt, foreignWt };
}

describe("manual worktree storage report and owner-selected removal", () => {
  it("keeps automatic removal disabled while allowing owner-selected deletion of safe worktrees", async () => {
    const env = await setupRepo();
    const removedCallbacks: string[] = [];
    let activeAgents: Array<{ id: string; cwd: string; workspaceId: string; lifecycle: string }> =
      [];
    let draining = false;
    const futureNow = Date.now() + 14 * DAY_MS;

    const service = openMergedWorktrees({
      // Automatic cleanup is OFF (null idleDays)
      idleDays: null,
      paseoHome: env.paseoHome,
      hostId: HOST_ID,
      projects: {
        list: async () => [
          {
            projectId: "proj-1",
            kind: "git" as const,
            rootPath: env.main,
            name: "repo",
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z",
          },
        ],
        loadedCleanly: async () => true,
      },
      workspaces: {
        list: async () => [],
        loadedCleanly: async () => true,
      },
      workspaceLock: createWorkspaceLifecycleLock(),
      agentStorage: { list: async () => [] },
      agentManager: {
        listAgents: () => activeAgents as never,
        isRestartDraining: () => draining,
      },
      terminals: {
        listDirectories: () => [],
        getUnavailableError: () => null,
        subscribeTerminalsChanged: () => () => {},
      },
      onRemoved: (path) => removedCallbacks.push(path),
      logger: pino({ level: "silent" }),
      now: () => futureNow,
    });

    try {
      // Automatic look() does nothing while automatic removal is off.
      expect(await service.look()).toEqual([]);
      expect(existsSync(env.mergedWt)).toBe(true);

      // Report sees live loaded agents: while mergedWt has an in-memory agent, it is kept.
      activeAgents = [{ id: "agt-1", cwd: env.mergedWt, workspaceId: "wks-1", lifecycle: "idle" }];
      const reportWhileLoaded = await service.report({ measure: false, idleDays: 7 });
      const mergedEntryLoaded = reportWhileLoaded.worktrees.find((w) => w.path === env.mergedWt);
      expect(mergedEntryLoaded?.keptBecause).toBe("thread-listed");

      // Once the agent is unloaded, report classifies mergedWt as removable and all others as kept.
      activeAgents = [];
      const report = await service.report({ measure: false, idleDays: 7 });
      expect(report.worktrees.find((w) => w.path === env.mergedWt)?.keptBecause).toBeNull();
      expect(report.worktrees.find((w) => w.path === env.unmergedWt)?.keptBecause).toBe("unmerged");
      expect(report.worktrees.find((w) => w.path === env.dirtyWt)?.keptBecause).toBe(
        "unsaved-files",
      );
      expect(report.worktrees.find((w) => w.path === env.foreignWt)?.keptBecause).toBe(
        "not-vorteo-made",
      );
      expect(report.worktrees.find((w) => w.path === env.main)?.keptBecause).toBe("primary");

      // Restart draining refuses manual removal without touching anything.
      draining = true;
      const drained = await service.removeSelected({ paths: [env.mergedWt], idleDays: 7 });
      expect(drained).toEqual({
        kind: "refused",
        reason: expect.stringContaining("restarting"),
      });
      expect(existsSync(env.mergedWt)).toBe(true);
      draining = false;

      // Manual removal deletes ONLY the safe selected worktree, refuses unsafe/arbitrary paths,
      // and keeps the Git branch intact.
      const outsidePath = join(env.root, "not-a-worktree");
      const outcome = await service.removeSelected({
        paths: [env.mergedWt, env.unmergedWt, env.dirtyWt, env.foreignWt, env.main, outsidePath],
        idleDays: 7,
      });
      expect(outcome.kind).toBe("done");
      if (outcome.kind !== "done") throw new Error("expected done");
      expect(outcome.results).toEqual([
        { path: env.mergedWt, removed: true, keptBecause: null, reason: null },
        {
          path: env.unmergedWt,
          removed: false,
          keptBecause: "unmerged",
          reason: expect.any(String),
        },
        {
          path: env.dirtyWt,
          removed: false,
          keptBecause: "unsaved-files",
          reason: expect.any(String),
        },
        {
          path: env.foreignWt,
          removed: false,
          keptBecause: "not-vorteo-made",
          reason: expect.any(String),
        },
        {
          path: env.main,
          removed: false,
          keptBecause: "primary",
          reason: expect.any(String),
        },
        {
          path: outsidePath,
          removed: false,
          keptBecause: "not-vorteo-made",
          reason: expect.stringContaining("not a registered project worktree"),
        },
      ]);

      expect(existsSync(env.mergedWt)).toBe(false);
      expect(existsSync(env.unmergedWt)).toBe(true);
      expect(existsSync(env.dirtyWt)).toBe(true);
      expect(existsSync(env.foreignWt)).toBe(true);
      expect(existsSync(env.main)).toBe(true);
      expect(removedCallbacks).toEqual([env.mergedWt]);
      // Branch stays intact after worktree removal.
      expect(() => git(env.main, "rev-parse", "--verify", "feat/merged")).not.toThrow();
    } finally {
      await service.stop();
    }
  });

  it("enforces owner-only access and explicit confirmation in WorktreeStorageSession", async () => {
    const replies: SessionOutboundMessage[] = [];
    let reportCalls = 0;
    let removeCalls = 0;
    let isOwner = false;

    const session = new WorktreeStorageSession({
      storage: {
        report: async () => {
          reportCalls += 1;
          return {
            madeAt: "2026-12-27T00:00:00.000Z",
            idleDays: 7,
            stoppedEarly: false,
            worktrees: [],
            notLookedAt: [],
            unreadableRepositories: [],
            damagedThreadRecords: 0,
            sizes: null,
            savedFiles: null,
          };
        },
        removeSelected: async () => {
          removeCalls += 1;
          return {
            kind: "done",
            results: [{ path: "/wt/a", removed: true, keptBecause: null, reason: null }],
          };
        },
      },
      reply: (msg) => replies.push(msg),
      isOwnerApp: () => isOwner,
      logger: pino({ level: "silent" }),
    });

    // Non-owner is refused BEFORE touching storage.
    await session.handle({ type: "worktree.storage.report.request", requestId: "r1" });
    await session.handle({
      type: "worktree.storage.remove.request",
      requestId: "r2",
      paths: ["/wt/a"],
      acknowledged: true,
    });
    expect(reportCalls).toBe(0);
    expect(removeCalls).toBe(0);
    expect(replies).toMatchObject([
      {
        type: "worktree.storage.report.response",
        payload: { requestId: "r1", code: "owner_only" },
      },
      {
        type: "worktree.storage.remove.response",
        payload: { requestId: "r2", code: "owner_only" },
      },
    ]);

    // Owner without acknowledged: true is refused.
    isOwner = true;
    replies.length = 0;
    await session.handle({
      type: "worktree.storage.remove.request",
      requestId: "r3",
      paths: ["/wt/a"],
      acknowledged: false as unknown as true,
    });
    expect(removeCalls).toBe(0);
    expect(replies[0]).toMatchObject({
      type: "worktree.storage.remove.response",
      payload: { requestId: "r3", code: "refused" },
    });

    // Owner with acknowledged: true succeeds.
    replies.length = 0;
    await session.handle({ type: "worktree.storage.report.request", requestId: "r4" });
    await session.handle({
      type: "worktree.storage.remove.request",
      requestId: "r5",
      paths: ["/wt/a"],
      acknowledged: true,
    });
    expect(reportCalls).toBe(1);
    expect(removeCalls).toBe(1);
    expect(replies).toMatchObject([
      {
        type: "worktree.storage.report.response",
        payload: { requestId: "r4", code: null, error: null },
      },
      {
        type: "worktree.storage.remove.response",
        payload: {
          requestId: "r5",
          code: null,
          error: null,
          results: [{ path: "/wt/a", removed: true, keptBecause: null, reason: null }],
        },
      },
    ]);
  });

  it("preserves exact trailing-whitespace paths without removing sibling worktrees", async () => {
    const env = await setupRepo();
    const plainWt = join(env.root, "wt-space");
    const trailingWt = join(env.root, "wt-space ");
    for (const [branch, target] of [
      ["feat/space-plain", plainWt],
      ["feat/space-trailing", trailingWt],
    ] as const) {
      git(env.main, "worktree", "add", "-b", branch, target, "origin/main");
      await writePaseoWorktreeMetadata(target, { baseRefName: "main", madeBy: HOST_ID });
      await lockVorteoWorktree(env.main, target);
    }

    const futureNow = Date.now() + 14 * DAY_MS;
    const service = openMergedWorktrees({
      idleDays: null,
      paseoHome: env.paseoHome,
      hostId: HOST_ID,
      projects: {
        list: async () => [
          {
            projectId: "proj-1",
            kind: "git" as const,
            rootPath: env.main,
            name: "repo",
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z",
          },
        ],
        loadedCleanly: async () => true,
      },
      workspaces: { list: async () => [], loadedCleanly: async () => true },
      workspaceLock: createWorkspaceLifecycleLock(),
      agentStorage: { list: async () => [] },
      agentManager: { listAgents: () => [] as never, isRestartDraining: () => false },
      terminals: {
        listDirectories: () => [],
        getUnavailableError: () => null,
        subscribeTerminalsChanged: () => () => {},
      },
      onRemoved: () => {},
      logger: pino({ level: "silent" }),
      now: () => futureNow,
    });

    try {
      const outcome = await service.removeSelected({ paths: [trailingWt], idleDays: 7 });
      expect(outcome).toEqual({
        kind: "done",
        results: [{ path: trailingWt, removed: true, keptBecause: null, reason: null }],
      });
      expect(existsSync(trailingWt)).toBe(false);
      expect(existsSync(plainWt)).toBe(true);
    } finally {
      await service.stop();
    }
  });

  it("tracks recently closed terminals even while automatic cleanup is disabled", async () => {
    const env = await setupRepo();
    let currentNow = Date.now() + 14 * DAY_MS;
    let notifyTerminal: ((event: { cwd: string }) => void) | null = null;

    const service = openMergedWorktrees({
      idleDays: null,
      paseoHome: env.paseoHome,
      hostId: HOST_ID,
      projects: {
        list: async () => [
          {
            projectId: "proj-1",
            kind: "git" as const,
            rootPath: env.main,
            name: "repo",
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z",
          },
        ],
        loadedCleanly: async () => true,
      },
      workspaces: { list: async () => [], loadedCleanly: async () => true },
      workspaceLock: createWorkspaceLifecycleLock(),
      agentStorage: { list: async () => [] },
      agentManager: { listAgents: () => [] as never, isRestartDraining: () => false },
      terminals: {
        listDirectories: () => [],
        getUnavailableError: () => null,
        subscribeTerminalsChanged: (listener) => {
          notifyTerminal = listener;
          return () => {
            notifyTerminal = null;
          };
        },
      },
      onRemoved: () => {},
      logger: pino({ level: "silent" }),
      now: () => currentNow,
    });

    try {
      service.start();
      expect(notifyTerminal).not.toBeNull();
      // Simulate terminal activity 1 day ago (now closed, so listDirectories is empty).
      currentNow -= DAY_MS;
      notifyTerminal!({ cwd: env.mergedWt });
      // Allow the fire-and-forget terminal-use timestamp write to flush.
      await new Promise((resolve) => setTimeout(resolve, 100));
      currentNow += DAY_MS;

      const report = await service.report({ measure: false, idleDays: 7 });
      expect(report.worktrees.find((w) => w.path === env.mergedWt)?.keptBecause).toBe(
        "recently-used",
      );
      const outcome = await service.removeSelected({ paths: [env.mergedWt], idleDays: 7 });
      expect(outcome).toEqual({
        kind: "done",
        results: [
          {
            path: env.mergedWt,
            removed: false,
            keptBecause: "recently-used",
            reason: expect.any(String),
          },
        ],
      });
      expect(existsSync(env.mergedWt)).toBe(true);
    } finally {
      await service.stop();
    }
  });

  it("cancels report() immediately during initial registry and agent reads", async () => {
    const env = await setupRepo();
    const never = new Promise<never>(() => {});
    const service = openMergedWorktrees({
      idleDays: null,
      paseoHome: env.paseoHome,
      hostId: HOST_ID,
      projects: { list: async () => [], loadedCleanly: async () => true },
      workspaces: { list: async () => [], loadedCleanly: async () => true },
      workspaceLock: createWorkspaceLifecycleLock(),
      agentStorage: { list: () => never },
      agentManager: { listAgents: () => [] as never, isRestartDraining: () => false },
      terminals: {
        listDirectories: () => [],
        getUnavailableError: () => null,
        subscribeTerminalsChanged: () => () => {},
      },
      onRemoved: () => {},
      logger: pino({ level: "silent" }),
    });

    try {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new Error("cancelled by caller")), 20);
      await expect(
        service.report({ measure: false, idleDays: 7, stop: controller.signal }),
      ).rejects.toThrow("Stopped");
    } finally {
      await service.stop();
    }
  });
});
