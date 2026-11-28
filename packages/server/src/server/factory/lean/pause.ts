import type { AgentManager } from "../../agent/agent-manager.js";
import type { AgentStorage } from "../../agent/agent-storage.js";
import type { WorkspaceRegistry } from "../../workspace-registry.js";
import type { FactoryGitHub } from "../project/claims.js";
import type { ProjectState } from "../project/state.js";
import { releasePausedLease } from "./issue-comments.js";
import type { LaunchLedger } from "./runners.js";
import type { SecurityLedger } from "./security-runtime.js";
import type { LeanStateStore, RunnerRef } from "./types.js";
import { isRunnerRepository } from "./runner-workspaces.js";

interface PauseRecovery {
  projectId: string;
  serverId: string;
  environment?: NonNullable<ProjectState["home"]>["environment"];
  readProject(): Promise<ProjectState | undefined>;
  runner: {
    agentManager: Pick<AgentManager, "hasInFlightRun" | "cancelAgentRun" | "closeAgent"> & {
      getAgent(id: string): { workspaceId?: string | null; provider: string } | null;
    };
    agentStorage: Pick<AgentStorage, "get">;
  };
  workspaces: Pick<WorkspaceRegistry, "get">;
  state: LeanStateStore;
  github: FactoryGitHub;
  canReleaseLeases(repository: string): Promise<boolean>;
  now(): Date;
}

export async function recoverPausedLean(input: PauseRecovery): Promise<void> {
  const { projectId, serverId, environment, readProject, workspaces, state, github, now } = input;
  const record = await readProject();
  if (
    !record?.enabled ||
    !record.paused ||
    record.mode !== "lean" ||
    (environment && record.home?.environment !== environment)
  )
    return;
  const { repository } = record;
  if (!isRunnerRepository(repository))
    throw new Error("Factory pause requires its saved repository.");
  async function requirePaused() {
    const current = await readProject();
    if (
      !current?.enabled ||
      !current.paused ||
      current.mode !== "lean" ||
      current.repository !== repository ||
      current.home?.environment !== record?.home?.environment
    )
      throw new Error("Factory pause authority changed during cleanup.");
  }
  const ledger: LaunchLedger & SecurityLedger = await state.read(projectId);
  const { agentManager, agentStorage } = input.runner;

  async function close(
    runner: Pick<RunnerRef, "agentId" | "serverId" | "account">,
    workspaceId?: string | null,
  ): Promise<void> {
    if (runner.serverId !== null)
      throw new Error("Factory pause cannot confirm a remote runner has stopped.");
    const live = agentManager.getAgent(runner.agentId);
    if (!live) {
      if (agentManager.hasInFlightRun(runner.agentId))
        throw new Error("Factory pause could not identify a running session.");
      return;
    }
    const stored = await agentStorage.get(runner.agentId);
    const workspace = live.workspaceId && (await workspaces.get(live.workspaceId));
    if (
      live.provider !== runner.account ||
      !workspace ||
      workspace.projectId !== projectId ||
      (workspaceId !== undefined && live.workspaceId !== workspaceId) ||
      (stored?.factoryRunnerProjectId && stored.factoryRunnerProjectId !== projectId)
    )
      throw new Error("Factory pause could not verify an active runner's ownership.");
    await requirePaused();
    if (agentManager.hasInFlightRun(runner.agentId)) {
      const result = await agentManager.cancelAgentRun(runner.agentId);
      if (result.status === "refused")
        throw new Error("Factory pause could not interrupt an active runner.");
    }
    await agentManager.closeAgent(runner.agentId);
    if (agentManager.hasInFlightRun(runner.agentId))
      throw new Error("Factory pause could not confirm that its runner stopped.");
  }

  const closings = await Promise.allSettled([
    ...Object.values(ledger.runners)
      .filter((runner) => runner.closedAt === null)
      .map((runner) => close(runner)),
    ...Object.values(ledger.pendingRunnerLaunches ?? {}).map((launch) =>
      close(launch.runner, launch.workspaceId),
    ),
    ...Object.values(ledger.runtimeSecurityLaunches ?? {}).map((launch) =>
      close(launch.binding.runner, launch.workspaceId),
    ),
  ]);
  const failures = closings.filter((result) => result.status === "rejected");
  if (failures.length)
    throw new AggregateError(
      failures.map((result) => result.reason),
      "Factory pause could not stop every owned runner.",
    );

  const installation = `${serverId}/${projectId}`;
  const issues = new Set(
    Object.values(ledger.leases)
      .filter((lease) => lease.installation === installation && !lease.released)
      .map((lease) => lease.issue),
  );
  if (!issues.size || !(await input.canReleaseLeases(repository))) return;
  for (const issue of issues) {
    await releasePausedLease(github, {
      state,
      projectId,
      repository,
      issue,
      here: installation,
      now: now(),
      async requirePaused() {
        if (!(await input.canReleaseLeases(repository)))
          throw new Error("Factory pause lease authority changed.");
        await requirePaused();
      },
    });
  }
}
