import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { StoredAgentRecord } from "../../agent/agent-storage.js";
import type { WorkspaceRecord } from "../../workspace-registry.js";
import { createAppliedSeqStore } from "../../session-host/applied-store.js";
import { sessionHostPaths } from "../../session-host/host-files.js";
import { createOperationRuntime, type OperationRuntimeInput } from "./operation-runtime.js";
import { recoverPausedLean } from "./pause.js";
import { createLeanStateStore } from "./state.js";
import type { LeanLedger } from "./types.js";

const now = () => new Date("2026-12-04T02:55:00.000Z");

type ExtendedLedger = LeanLedger & {
  runtimeClaims?: Record<
    string,
    { status: "held"; branch: string; attemptId: string; baseSha: string; startedAt: string }
  >;
  runtimeMerges?: Record<number, { settled?: boolean }>;
  pausedHostReleaseIntents?: Record<number, { pauseId: string }>;
};

async function createClosedLegacyFixture(home: string) {
  const projectId = "prj_mira";
  const serverId = "srv_m2";
  const installation = `${serverId}/${projectId}`;
  const repository = "terran-labs/mira";
  const state = createLeanStateStore(home);
  const builderId = "1e721701-6996-5652-8eaf-e532e3ecffcf";
  const leadId = "87621aa4-5e0a-52cd-813b-a85c09ccef91";
  const builderWorkspaceId = "wks_builder_157";
  const leadWorkspaceId = "wks_lead_157";

  await state.mutate(projectId, (ledger: ExtendedLedger) => {
    ledger.leases[157] = {
      issue: 157,
      branch: "factory/issue-157",
      installation,
      protocol: 1,
      expiresAt: "2026-12-03T22:03:41.006Z",
      renewedAt: "2026-12-03T20:03:43Z",
      seenUnchangedSince: "2026-12-03T20:03:44.586Z",
      released: true,
    };
    ledger.runtimeClaims = {
      "157": {
        status: "held",
        branch: "factory/issue-157",
        attemptId: "ef5d93b9-967a-4987-9ddf-58138fdcbaa8",
        baseSha: "944fcff1ce426019e26f9c13a2f395491fff391e",
        startedAt: "2026-12-02T22:39:34.154Z",
      },
    };
    ledger.runners[builderId] = {
      agentId: builderId,
      serverId: null,
      role: "lead",
      account: "codex-account-1",
      accountDefinition: "account/codex-1",
      providerType: "codex",
      installation,
      openedAt: "2026-12-03T03:18:25.060Z",
      attempt: 1,
      issue: 157,
      closedAt: null,
      closeReason: null,
      workspaceId: builderWorkspaceId,
    };
    ledger.runners[leadId] = {
      agentId: leadId,
      serverId: null,
      role: "foreman-op",
      account: "claude-account-1",
      accountDefinition: "managed/claude-1",
      providerType: "claude",
      installation,
      openedAt: "2026-12-03T06:23:04.010Z",
      attempt: 1,
      issue: 157,
      closedAt: null,
      closeReason: null,
      workspaceId: leadWorkspaceId,
    };
    ledger.deadlines["runtime-wait:157:parked:abc"] = {
      since: "2026-12-03T11:29:41.613Z",
      deadline: "2026-12-03T12:59:48.742Z",
      firedAt: null,
      breaches: 1,
    };
    ledger.pendingEvents.push(
      {
        routed: {
          id: "evt-157-building",
          at: "2026-12-03T06:22:21.380Z",
          class: "judgment",
          issue: 157,
          event: {
            kind: "stall",
            issue: 157,
            stage: "building",
            waitingSince: "2026-12-03T03:21:26.693Z",
            deadline: "2026-12-03T06:21:50.332Z",
          },
        },
        queuedAt: "2026-12-03T06:22:21.380Z",
        deliveredAt: "2026-12-03T06:23:04.054Z",
      },
      {
        routed: {
          id: "evt-157-parked",
          at: "2026-12-03T07:07:14.671Z",
          class: "judgment",
          issue: 157,
          event: {
            kind: "stall",
            issue: 157,
            stage: "parked",
            waitingSince: "2026-12-03T06:53:36.767Z",
            deadline: "2026-12-03T07:06:40.453Z",
          },
        },
        queuedAt: "2026-12-03T07:07:14.671Z",
        deliveredAt: null,
      },
    );
  });

  const storedAgents = new Map<string, StoredAgentRecord>([
    [
      builderId,
      {
        id: builderId,
        provider: "codex-account-1",
        cwd: "/tmp/builder-157",
        workspaceId: builderWorkspaceId,
        factoryRunnerProjectId: projectId,
        createdAt: "2026-12-03T03:18:25.060Z",
        updatedAt: "2026-12-03T17:40:00.000Z",
        labels: {},
        lastStatus: "closed",
      },
    ],
    [
      leadId,
      {
        id: leadId,
        provider: "claude-account-1",
        cwd: "/tmp/lead-157",
        workspaceId: leadWorkspaceId,
        factoryRunnerProjectId: projectId,
        createdAt: "2026-12-03T06:23:04.010Z",
        updatedAt: "2026-12-03T17:40:00.000Z",
        labels: {},
        lastStatus: "closed",
      },
    ],
  ]);

  const workspaces = new Map<string, WorkspaceRecord>([
    [
      builderWorkspaceId,
      {
        workspaceId: builderWorkspaceId,
        projectId,
        title: "Builder #157",
        createdAt: "2026-12-03T03:18:25.060Z",
        updatedAt: "2026-12-03T03:18:25.060Z",
        archivedAt: null,
      } as WorkspaceRecord,
    ],
    [
      leadWorkspaceId,
      {
        workspaceId: leadWorkspaceId,
        projectId,
        title: "Lead #157",
        createdAt: "2026-12-03T06:23:04.010Z",
        updatedAt: "2026-12-03T06:23:04.010Z",
        archivedAt: null,
      } as WorkspaceRecord,
    ],
  ]);

  return {
    projectId,
    serverId,
    repository,
    state,
    builderId,
    leadId,
    storedAgents,
    workspaces,
    readProject: async () => ({
      mode: "lean" as const,
      repository,
      enabled: true,
      paused: true,
      cleanupPending: true,
      leanPauseId: "pause-157",
      roles: {},
      workers: {
        planning: true,
        plannerProfileId: null,
        workerProfileId: null,
        reviewerProfileId: null,
      },
      home: { environment: "host" as const, projectId },
    }),
  };
}

describe("paused recovery for closed legacy local runners after machine transition", () => {
  it("settles closed Builder and foreman-op ledger records, stale claim, deadlines, and pending events for a closed GitHub issue while preserving remote branch evidence", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "lean-closed-legacy-"));
    try {
      const fx = await createClosedLegacyFixture(home);
      const rest = vi.fn(async (method: string, route: string) => {
        if (method === "GET" && route === "repos/terran-labs/mira/issues/157") {
          return { number: 157, state: "closed" };
        }
        throw new Error(`Unexpected GitHub call: ${method} ${route}`);
      });

      await recoverPausedLean({
        projectId: fx.projectId,
        paseoHome: home,
        serverId: fx.serverId,
        environment: "host",
        readProject: fx.readProject,
        state: fx.state,
        now,
        workspaces: { get: async (id) => fx.workspaces.get(id) ?? null },
        runner: {
          agentStorage: { get: async (id) => fx.storedAgents.get(id) ?? null },
          agentManager: {
            getAgent: () => null,
            hasInFlightRun: () => false,
            cancelAgentRun: vi.fn(),
            closeAgent: vi.fn(),
          },
        },
        github: { rest },
        claimMode: async () => "machine",
        retryMachineClaims: vi.fn(async () => {}),
        canReleaseLeases: vi.fn(async () => false),
      });

      expect(rest).toHaveBeenCalledTimes(1);
      expect(rest).toHaveBeenCalledWith("GET", "repos/terran-labs/mira/issues/157");
      const saved: ExtendedLedger = await fx.state.read(fx.projectId);
      expect(saved.runners[fx.builderId].closedAt).toBe(now().toISOString());
      expect(saved.runners[fx.leadId].closedAt).toBe(now().toISOString());
      expect(saved.runtimeClaims?.["157"]).toBeUndefined();
      expect(saved.deadlines["runtime-wait:157:parked:abc"]).toBeUndefined();
      expect(saved.answeredEvents["evt-157-building"]).toBe(now().toISOString());
      expect(saved.answeredEvents["evt-157-parked"]).toBe(now().toISOString());
      expect(saved.leases[157].released).toBe(true);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("refuses fail-closed when the GitHub issue is still open", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "lean-closed-legacy-open-"));
    try {
      const fx = await createClosedLegacyFixture(home);
      const rest = vi.fn(async () => ({ number: 157, state: "open" }));

      await expect(
        recoverPausedLean({
          projectId: fx.projectId,
          paseoHome: home,
          serverId: fx.serverId,
          environment: "host",
          readProject: fx.readProject,
          state: fx.state,
          now,
          workspaces: { get: async (id) => fx.workspaces.get(id) ?? null },
          runner: {
            agentStorage: { get: async (id) => fx.storedAgents.get(id) ?? null },
            agentManager: {
              getAgent: () => null,
              hasInFlightRun: () => false,
              cancelAgentRun: vi.fn(),
              closeAgent: vi.fn(),
            },
          },
          github: { rest },
          claimMode: async () => "machine",
          retryMachineClaims: vi.fn(async () => {}),
          canReleaseLeases: vi.fn(async () => false),
        }),
      ).rejects.toThrow("machine claims or runners still in custody");

      const saved: ExtendedLedger = await fx.state.read(fx.projectId);
      expect(saved.runners[fx.builderId].closedAt).toBeNull();
      expect(saved.runners[fx.leadId].closedAt).toBeNull();
      expect(saved.runtimeClaims?.["157"]?.status).toBe("held");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("refuses fail-closed when a runner still has a session-host applied sequence or machine hostBuilderAssignment", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "lean-closed-legacy-hosted-"));
    try {
      const fx = await createClosedLegacyFixture(home);
      const applied = createAppliedSeqStore(sessionHostPaths(home));
      await applied.write(fx.builderId, { hostId: "host-1", lastAppliedSeq: 42 });
      const rest = vi.fn(async () => ({ number: 157, state: "closed" }));

      await expect(
        recoverPausedLean({
          projectId: fx.projectId,
          paseoHome: home,
          serverId: fx.serverId,
          environment: "host",
          readProject: fx.readProject,
          state: fx.state,
          now,
          workspaces: { get: async (id) => fx.workspaces.get(id) ?? null },
          runner: {
            agentStorage: { get: async (id) => fx.storedAgents.get(id) ?? null },
            agentManager: {
              getAgent: () => null,
              hasInFlightRun: () => false,
              cancelAgentRun: vi.fn(),
              closeAgent: vi.fn(),
            },
          },
          github: { rest },
          claimMode: async () => "machine",
          retryMachineClaims: vi.fn(async () => {}),
          canReleaseLeases: vi.fn(async () => false),
        }),
      ).rejects.toThrow("machine claims or runners still in custody");
      expect(rest).not.toHaveBeenCalled();

      const home2 = await mkdtemp(path.join(os.tmpdir(), "lean-closed-legacy-machine-"));
      try {
        const fx2 = await createClosedLegacyFixture(home2);
        await fx2.state.mutate(fx2.projectId, (ledger) => {
          ledger.hostBuilderAssignments = {
            [fx2.builderId]: {
              issue: 157,
              generation: "gen-1",
              workspaceId: "wks_builder_157",
              cwd: "/tmp/builder-157",
            },
          };
        });
        await expect(
          recoverPausedLean({
            projectId: fx2.projectId,
            paseoHome: home2,
            serverId: fx2.serverId,
            environment: "host",
            readProject: fx2.readProject,
            state: fx2.state,
            now,
            workspaces: { get: async (id) => fx2.workspaces.get(id) ?? null },
            runner: {
              agentStorage: { get: async (id) => fx2.storedAgents.get(id) ?? null },
              agentManager: {
                getAgent: () => null,
                hasInFlightRun: () => false,
                cancelAgentRun: vi.fn(),
                closeAgent: vi.fn(),
              },
            },
            github: { rest },
            claimMode: async () => "machine",
            retryMachineClaims: vi.fn(async () => {}),
            canReleaseLeases: vi.fn(async () => false),
          }),
        ).rejects.toThrow("machine claims or runners still in custody");
      } finally {
        await rm(home2, { recursive: true, force: true });
      }
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

function createLeadFixture(paseoHome: string) {
  const projectId = "fixture";
  const state = createLeanStateStore(paseoHome);
  const briefs: string[] = [];
  const applyDecision = vi.fn<OperationRuntimeInput["actions"]["applyDecision"]>(async () => {});
  const prompt = vi.fn<OperationRuntimeInput["runners"]["prompt"]>(async () => "sent");
  const lastReply = vi.fn<OperationRuntimeInput["runners"]["lastReply"]>(async () => null);
  const input: OperationRuntimeInput = {
    paseoHome,
    projectId,
    state,
    now,
    status: async () => ({
      projectId,
      mode: "lean",
      installation: "host/fixture",
      revision: 0,
      lanes: [],
      issues: [],
      escalations: [],
      alerts: [],
    }),
    holdsIntake: async () => true,
    ownerThread: async () => "conversational-lead",
    candidate: async () => null,
    questions: { readQuestions: async () => [], mutateQuestions: vi.fn(async () => []) },
    actions: {
      applyDecision,
      describeWait: async () => ({ issue: 157, stage: "building" }),
      retryWait: vi.fn(async () => {}),
      postSendBack: async () => {},
      sendBackToBuilder: async () => {},
    },
    runners: {
      async open({ issue, role, brief, privateAcceptance }) {
        briefs.push(brief);
        const runner = {
          agentId: `session-${briefs.length}`,
          role,
          ...(privateAcceptance && { privateAcceptance }),
          issue,
          serverId: null,
          account: null,
          accountDefinition: null,
          providerType: null,
          openedAt: now().toISOString(),
          attempt: 1,
          closedAt: null,
          closeReason: null,
        };
        await state.mutate(projectId, (ledger) => {
          ledger.runners[runner.agentId] = runner;
        });
        return runner;
      },
      prompt,
      close: vi.fn(async (runner) => {
        await state.mutate(projectId, (ledger) => {
          ledger.runners[runner.agentId].closedAt = now().toISOString();
        });
        return { closed: true as const };
      }),
      reattach: async () => ({ attached: [], gone: [] }),
      lastReply,
      onStatus: () => () => {},
    },
  };
  return {
    state,
    briefs,
    applyDecision,
    prompt,
    lastReply,
    open: () => createOperationRuntime(input),
  };
}

describe("operational Factory Lead reply parsing and bounded invalid-reply recovery", () => {
  it("accepts a prose preamble followed by a single trailing fenced JSON decision", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "lean-lead-fenced-"));
    try {
      const fx = createLeadFixture(home);
      const operations = fx.open();
      const event = await operations.router.route({
        kind: "stall",
        issue: 157,
        stage: "building",
        waitingSince: "2026-12-03T03:21:26.693Z",
        deadline: "2026-12-03T06:21:50.332Z",
      });
      await operations.reconcile();
      const runner = (await fx.state.read("fixture")).runners["session-1"];
      expect(fx.briefs[0]).toContain("You have no tools in this session");
      expect(fx.briefs[0]).toContain('kind "replan" (issue, reason)');

      fx.lastReply.mockResolvedValueOnce(
        [
          "The builder has stalled for three hours without pushing.",
          "",
          "```json",
          JSON.stringify({
            method: "decide",
            input: {
              decision: { kind: "replan", issue: 157, reason: "Restart with a narrower plan." },
            },
          }),
          "```",
        ].join("\n"),
      );

      await operations.onRunnerIdle(runner);
      expect(fx.applyDecision).toHaveBeenCalledOnce();
      expect((await fx.state.read("fixture")).answeredEvents[event.id]).toBe(now().toISOString());
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("prompts on unparseable or schema-invalid Lead replies, avoids infinite loops on static replies, and accepts a corrected turn", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "lean-lead-retry-"));
    try {
      const fx = createLeadFixture(home);
      const operations = fx.open();
      const event = await operations.router.route({
        kind: "stall",
        issue: 157,
        stage: "building",
        waitingSince: "2026-12-03T03:21:26.693Z",
        deadline: "2026-12-03T06:21:50.332Z",
      });
      await operations.reconcile();
      const runner = (await fx.state.read("fixture")).runners["session-1"];

      // 1. Ambiguous double-fenced reply -> prompts once, does not throw or loop on unchanged text.
      const ambiguous = [
        "```json",
        JSON.stringify({
          method: "decide",
          input: { decision: { kind: "replan", issue: 157, reason: "First" } },
        }),
        "```",
        "```json",
        JSON.stringify({
          method: "decide",
          input: { decision: { kind: "block", issue: 157, reason: "Second" } },
        }),
        "```",
      ].join("\n");
      fx.lastReply.mockResolvedValue(ambiguous);
      await operations.onRunnerIdle(runner);
      await operations.onRunnerIdle(runner);
      expect(fx.prompt).toHaveBeenCalledTimes(1);
      expect(fx.applyDecision).not.toHaveBeenCalled();

      // 2. Schema-invalid JSON (matches 87621aa4's actual mistake: string decision) -> second retry prompt.
      const wrongSchema = JSON.stringify({
        method: "decide",
        input: { decision: "replan", issue: 157, reason: "Wrong shape" },
      });
      fx.lastReply.mockResolvedValue(wrongSchema);
      await operations.onRunnerIdle(runner);
      await operations.onRunnerIdle(runner);
      expect(fx.prompt).toHaveBeenCalledTimes(2);
      expect(fx.applyDecision).not.toHaveBeenCalled();

      // 3. Corrected standalone trailing JSON object -> succeeds cleanly.
      fx.lastReply.mockResolvedValue(
        `Decision ready.\n${JSON.stringify({
          method: "decide",
          input: { decision: { kind: "replan", issue: 157, reason: "Corrected shape." } },
        })}`,
      );
      await operations.onRunnerIdle(runner);
      expect(fx.applyDecision).toHaveBeenCalledOnce();
      expect((await fx.state.read("fixture")).answeredEvents[event.id]).toBe(now().toISOString());
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("throws once after exhausting invalid-reply retries and skips identical unchanged replies thereafter", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "lean-lead-exhaust-"));
    try {
      const fx = createLeadFixture(home);
      fx.prompt.mockResolvedValue("gone");
      const operations = fx.open();
      await operations.router.route({
        kind: "stall",
        issue: 157,
        stage: "building",
        waitingSince: "2026-12-03T03:21:26.693Z",
        deadline: "2026-12-03T06:21:50.332Z",
      });
      await operations.reconcile();
      const runner = (await fx.state.read("fixture")).runners["session-1"];

      fx.lastReply.mockResolvedValue("Plain prose with no JSON decision.");
      await expect(operations.onRunnerIdle(runner)).rejects.toThrow(
        "Factory Lead returned an invalid decision. Expected one JSON object.",
      );
      // Subsequent idle ticks on the exact same unchanged reply do not throw in a loop.
      await expect(operations.onRunnerIdle(runner)).resolves.toBeUndefined();
      expect(fx.prompt).toHaveBeenCalledTimes(1);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
