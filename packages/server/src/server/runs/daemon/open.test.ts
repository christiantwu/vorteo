import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTestLogger } from "../../../test-utils/test-logger.js";
import { AgentManager } from "../../agent/agent-manager.js";
import { AgentStorage } from "../../agent/agent-storage.js";
import { FACTORY_ACTIONS, ONE_ISSUE_GRAPH } from "../../factory/lean/practice/one-issue.js";
import { createRunRecordStore } from "../record/store.js";
import type { RunService } from "../service.js";
import { openGraphRuns } from "./open.js";

/**
 * What the daemon opens, with nothing in place of its parts. Factory's actions change a repository
 * by themselves, so neither a thread nor the daemon may reach one by starting a run.
 */

const logger = createTestLogger();
const WAIT = { kind: "wait", signal: "time", target: "60" };

let home: string;
let agentManager: AgentManager;
let service: RunService | null;

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "paseo-open-graph-runs-"));
  service = null;
});

afterEach(async () => {
  await service?.close();
  await agentManager.flushForShutdown();
  await rm(home, { recursive: true, force: true });
});

function open(enabled: boolean | undefined): RunService | null {
  const agentStorage = new AgentStorage(path.join(home, "agents"), logger);
  agentManager = new AgentManager({ clients: {}, registry: agentStorage, logger });
  const resolveCreateConfig = () => Promise.reject(new Error("No thread is made here."));
  service = openGraphRuns({
    enabled,
    paseoHome: home,
    serverId: "server",
    actions: FACTORY_ACTIONS,
    create: {
      agentManager,
      agentStorage,
      logger,
      providerSnapshotManager: { resolveCreateConfig },
    },
    adoptions: { has: () => false },
    waitForResume: async () => {},
  });
  return service;
}

function opened(): RunService {
  const runs = open(true);
  if (!runs) throw new Error("Graph runs are on.");
  return runs;
}

function graphWith(command: object) {
  const step = { kind: "step", name: "The step", doer: { by: "command", command } };
  return { format: 1, id: "one-step", name: "One step", spendingLimitTokens: null, items: [step] };
}

/** Read from the record, as no thread may look at a run that the daemon started. */
async function startedSteps(runId: string) {
  const { moves } = await createRunRecordStore({ home, now: () => new Date() }).read(runId);
  return moves.filter((move) => move.move === "started");
}

type Start = (runs: RunService, graphId: string) => ReturnType<RunService["startRun"]>;

/** A thread that may do everything a thread can be allowed to. */
const byThread: Start = (runs, graphId) =>
  runs.startRun({
    callerAgentId: "starter",
    graphId,
    graphVersion: 1,
    request: "Fix the login page",
    runKey: "first",
    directory: home,
    callerDirectory: home,
    callerRunsCommandsFreely: true,
    callerMaySendMessages: true,
  });

/** The daemon itself, with leave to run commands. */
const byDaemon: Start = (runs, graphId) =>
  runs.startServiceRun({
    service: "lean-factory",
    graphId,
    graphVersion: 1,
    request: "Fix the login page",
    runKey: "first",
    directory: home,
    allowedRootDirectory: home,
    runsCommandsFreely: true,
  });

describe.each([
  ["a thread", byThread],
  ["the daemon itself", byDaemon],
])("a run that %s would start", (_who, start) => {
  it.each(FACTORY_ACTIONS)("starts no run that would do Factory's action %s", async (action) => {
    const runs = opened();
    expect(await runs.saveGraph(graphWith({ kind: "action", action }))).toMatchObject({
      kind: "saved",
    });
    expect(await start(runs, "one-step")).toEqual({
      kind: "refused",
      reason: "This Vorteo cannot yet do these steps: The step.",
    });
    expect(await runs.listRuns(10)).toEqual({ runs: [], truncated: false });
  });

  it("starts no run of Factory's whole path, for the sake of each of its actions", async () => {
    const runs = opened();
    expect(await runs.saveGraph(ONE_ISSUE_GRAPH)).toMatchObject({ kind: "saved" });
    const names =
      "Clear to build, Checks, Checks after review, Sensitive files, Existing tests, Merge";
    expect(await start(runs, ONE_ISSUE_GRAPH.id)).toEqual({
      kind: "refused",
      reason: `This Vorteo cannot yet do these steps: ${names}.`,
    });
    expect(await runs.listRuns(10)).toEqual({ runs: [], truncated: false });
  });

  it("starts the same run when its step is one that it can do", async () => {
    const runs = opened();
    await runs.saveGraph(graphWith(WAIT));
    const verdict = await start(runs, "one-step");
    if (verdict.kind !== "started") throw new Error(verdict.kind);
    // A run is on record before its step begins. The step's tie is written down once it has.
    await expect
      .poll(() => startedSteps(verdict.runId), { timeout: 10_000 })
      .toMatchObject([{ ticket: { place: "0" }, link: { kind: "command" } }]);
    // The list waits its turn behind that write, so the daemon is done with the folder after it.
    expect((await runs.listRuns(10)).runs).toHaveLength(1);
  });
});

it.each([false, undefined])("opens nothing while graph runs are %s", (enabled) => {
  expect(open(enabled)).toBeNull();
});
