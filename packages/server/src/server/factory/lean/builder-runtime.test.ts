import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FactoryGitHub } from "../project/claims.js";
import { BuilderGitRefusal } from "./builder-git.js";
import {
  builderPlanInstructions,
  builderReplyInstructions,
  createProjectBuilderRuntime,
  readBuilderPlanReply,
} from "./builder-runtime.js";
import { createLeanStateStore } from "./state.js";
import { LEAN_PROTOCOL_MAJOR, type LeanLedger, type RunnerRef } from "./types.js";

vi.mock("@getpaseo/server/factory-project", () => ({
  projectFactoryClaimBranch: (issue: number) => `factory/issue-${issue}`,
}));
vi.mock("../project/claims.js", () => ({ OWNER_ONLY_FILES: [] }));

const issue = 157;
const branch = `factory/issue-${issue}`;
const projectId = "prj_test";
const repository = "terran-labs/mira";
const installation = "srv_host/prj_test";
const agentId = "builder-157";
const workspaceId = "wks_builder_157";
const planId = "a".repeat(64);
const baseHead = "b".repeat(40);
const publishedHead = "c".repeat(40);
const now = () => new Date("2026-12-03T03:24:00.000Z");

const runner: RunnerRef = {
  agentId,
  role: "lead",
  serverId: null,
  account: "codex-account-1",
  accountDefinition: null,
  providerType: "codex",
  openedAt: "2026-12-03T03:18:25.000Z",
  attempt: 1,
  issue,
};

const validPlan = {
  issue,
  planRequest: "d".repeat(64),
  approach: "Group player release notes by Pacific day with a Releases section.",
  tests: "Run unit tests and browser checks.",
  risks: "Timezone boundary formatting.",
  outOfScope: "Unrelated settings UI.",
  files: ["src/ui/updates/days.ts", "src/ui/updates/about.ts"],
  heavy: true,
};

const validReady = {
  issue,
  planId,
  expectedHead: baseHead,
  files: [
    { path: "src/ui/updates/days.ts", kind: "write" as const },
    { path: "src/ui/updates/about.ts", kind: "write" as const },
  ],
};

describe("readBuilderPlanReply", () => {
  it("parses exact-prefix and trailing standalone FACTORY BUILDER PLAN blocks", () => {
    expect(
      readBuilderPlanReply(`FACTORY BUILDER PLAN\n${JSON.stringify(validPlan)}`, issue),
    ).toEqual(validPlan);
    const trailing = [
      "I inspected the updates view and am ready to return FACTORY BUILDER PLAN below.",
      "",
      "FACTORY BUILDER PLAN",
      JSON.stringify(validPlan),
      "",
    ].join("\r\n");
    expect(readBuilderPlanReply(trailing, issue)).toEqual(validPlan);
  });

  it("returns null for plain prose with no standalone plan header", () => {
    expect(
      readBuilderPlanReply("Still investigating FACTORY BUILDER PLAN details.", issue),
    ).toBeNull();
  });

  it("refuses duplicate headers, trailing prose after JSON, and oversized payloads", () => {
    const duplicate = [
      "FACTORY BUILDER PLAN",
      JSON.stringify(validPlan),
      "FACTORY BUILDER PLAN",
      JSON.stringify(validPlan),
    ].join("\n");
    expect(() => readBuilderPlanReply(duplicate, issue)).toThrow(BuilderGitRefusal);

    const trailingText = `Summary.\n\nFACTORY BUILDER PLAN\n${JSON.stringify(validPlan)}\nDone!`;
    expect(() => readBuilderPlanReply(trailingText, issue)).toThrow(BuilderGitRefusal);

    const huge = `FACTORY BUILDER PLAN\n${" ".repeat(24 * 1024 + 10)}${JSON.stringify(validPlan)}`;
    expect(() => readBuilderPlanReply(huge, issue)).toThrow(BuilderGitRefusal);
  });
});

describe("builder structured reply instructions", () => {
  it("instruct Builders to end with a standalone header line and raw JSON object", () => {
    expect(builderPlanInstructions(issue)).toContain("exact standalone line FACTORY BUILDER PLAN");
    expect(builderReplyInstructions(planId, baseHead, issue)).toContain(
      "exact standalone line FACTORY BUILDER READY",
    );
  });
});

describe("createProjectBuilderRuntime.capture", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(await realpath(tmpdir()), "builder-runtime-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function setupRuntime(preseedPublishedHead?: string) {
    const workspaceDir = join(root, "workspace");
    const socketRoot = join(root, "sockets");
    const privateRoot = join(root, "private");
    await mkdir(workspaceDir, { recursive: true });
    await mkdir(socketRoot, { recursive: true });
    await mkdir(privateRoot, { recursive: true });
    const state = createLeanStateStore(root);
    const publicationKey = createHash("sha256")
      .update(JSON.stringify([agentId, validReady]))
      .digest("hex");

    await state.mutate(
      projectId,
      (
        ledger: LeanLedger & {
          builderPublications?: Record<string, unknown>;
          builderReplyPublications?: Record<
            string,
            { issue: number; agentId: string; head: string; pull: number | null }
          >;
        },
      ) => {
        ledger.runners[agentId] = {
          ...runner,
          closedAt: null,
          closeReason: null,
          workspaceId,
        };
        ledger.leases[issue] = {
          issue,
          branch,
          installation,
          renewedAt: "2026-12-03T03:20:00.000Z",
          expiresAt: "2026-12-03T05:20:00.000Z",
          seenUnchangedSince: "2026-12-03T03:20:00.000Z",
          protocol: LEAN_PROTOCOL_MAJOR,
          released: false,
        };
        if (preseedPublishedHead) {
          ledger.builderPublications = {
            receipt: {
              issue,
              builderAgentId: agentId,
              workspaceId,
              planId,
              branch,
              previousHead: baseHead,
              head: preseedPublishedHead,
              paths: validReady.files.map((file) => file.path),
              preparedAt: now().toISOString(),
              pushedAt: now().toISOString(),
            },
          };
          ledger.builderReplyPublications = {
            [publicationKey]: {
              issue,
              agentId,
              head: preseedPublishedHead,
              pull: null,
            },
          };
        }
      },
    );

    const pull = {
      number: 201,
      state: "open" as const,
      head: { sha: publishedHead, ref: branch, repo: { full_name: repository } },
      base: { ref: "main", repo: { full_name: repository } },
    };
    let created = false;
    const rest = vi.fn<FactoryGitHub["rest"]>(async (method, route) => {
      if (method === "GET" && route === `repos/${repository}/git/ref/heads/${branch}`) {
        return {
          status: 200,
          body: { ref: `refs/heads/${branch}`, object: { sha: publishedHead } },
        };
      }
      if (method === "GET" && route.startsWith(`repos/${repository}/pulls?`)) {
        return { status: 200, body: created ? [pull] : [] };
      }
      if (method === "POST" && route === `repos/${repository}/pulls`) {
        created = true;
        return { status: 201, body: pull };
      }
      throw new Error(`Unexpected GitHub request ${method} ${route}`);
    });

    const runtime = createProjectBuilderRuntime({
      options: {
        socketRoot,
        privateRoot,
        codexPath: join(root, "codex"),
        authorizeGitPush: async () => "fixture-token",
      },
      projectId,
      installation,
      repository,
      issue,
      state,
      now,
      github: { rest },
      agents: {
        async get(id) {
          if (id !== agentId) return null;
          return { workspaceId, archivedAt: null, config: {} } as never;
        },
      },
      workspaces: {
        async get(id) {
          if (id !== workspaceId) return null;
          return {
            workspaceId,
            projectId,
            archivedAt: null,
            kind: "worktree",
            branch,
            cwd: workspaceDir,
          } as never;
        },
      },
      async readIntakeEpoch() {
        return 1;
      },
      async readApprovedPlan(id) {
        if (id !== agentId) return null;
        return {
          planId,
          expectedHead: baseHead,
          approvedPaths: validReady.files.map((file) => file.path),
          protectedPaths: [],
          baseBranch: "main",
        };
      },
    });

    await runtime.ingress.register({
      agentId,
      projectId,
      issue,
      workspaceId,
      cwd: workspaceDir,
    });

    return { runtime, rest, state, publicationKey };
  }

  it("captures a trailing FACTORY BUILDER READY block after summary prose and is idempotent", async () => {
    const { runtime, rest, state, publicationKey } = await setupRuntime(publishedHead);
    const reply = [
      "Updates now shows a daily summary followed by a Releases section.",
      "",
      "Mentioning FACTORY BUILDER READY inline does not confuse the parser.",
      "",
      "FACTORY BUILDER READY",
      JSON.stringify(validReady),
      "",
    ].join("\r\n");

    try {
      await expect(runtime.capture(runner, reply)).resolves.toBe(true);
      expect(rest).toHaveBeenCalledWith(
        "POST",
        `repos/${repository}/pulls`,
        expect.objectContaining({ head: branch, base: "main" }),
      );
      const saved = (await state.read(projectId)) as LeanLedger & {
        builderReplyPublications?: Record<string, { pull: number | null }>;
      };
      expect(saved.builderReplyPublications?.[publicationKey]?.pull).toBe(201);
      await expect(runtime.capture(runner, reply)).resolves.toBe(false);
    } finally {
      runtime.ingress.close();
    }
  });

  it("returns false for plain prose and refuses duplicate, malformed, or oversized ready blocks", async () => {
    const { runtime } = await setupRuntime();
    try {
      await expect(
        runtime.capture(runner, "Still running syntax checks before FACTORY BUILDER READY."),
      ).resolves.toBe(false);

      const duplicate = [
        "Summary",
        "FACTORY BUILDER READY",
        JSON.stringify(validReady),
        "FACTORY BUILDER READY",
        JSON.stringify(validReady),
      ].join("\n");
      await expect(runtime.capture(runner, duplicate)).rejects.toThrow(BuilderGitRefusal);

      const trailingText = `Done.\n\nFACTORY BUILDER READY\n${JSON.stringify(validReady)}\nThanks!`;
      await expect(runtime.capture(runner, trailingText)).rejects.toThrow(BuilderGitRefusal);

      const emptyAfterHeader = "Done.\n\nFACTORY BUILDER READY";
      await expect(runtime.capture(runner, emptyAfterHeader)).rejects.toThrow(BuilderGitRefusal);

      const oversized = `Done.\n\nFACTORY BUILDER READY\n${" ".repeat(96 * 1024 + 10)}${JSON.stringify(validReady)}`;
      await expect(runtime.capture(runner, oversized)).rejects.toThrow(BuilderGitRefusal);
    } finally {
      runtime.ingress.close();
    }
  });
});
