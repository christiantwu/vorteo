import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createRunDriver, type StepToStart } from "../engine/driver.js";
import { checkGraph } from "../graph/checks.js";
import { createRunPorts } from "../ports/router.js";
import { createRunRecordStore } from "../record/store.js";
import { createRunService } from "../service.js";
import { createDeliveryActions, type DeliveryActionPorts } from "./actions.js";
import {
  actionsRequiredForStage,
  buildVorteoDeliveryGraph,
  DELIVERY_ACTIONS,
  DELIVERY_STEP_NAMES,
  type DeliveryStage,
} from "./graphs.js";
import {
  appendDeliveryParityEntry,
  compareDeliveryStageEvidence,
  deliveryParityLogPath,
  evaluateDeliveryStageQualification,
  extractRunDeliveryEvidence,
  readDeliveryParityLog,
  REQUIRED_DELIVERY_STAGE_MATCHES,
} from "./parity.js";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

const BUILDS_AGENT_ID = "builds-coordinator-thread";
const SHA_1 = "1111111111111111111111111111111111111111";
const SHA_2 = "2222222222222222222222222222222222222222";
const MERGE_SHA = "3333333333333333333333333333333333333333";

function hasEnded(record: { moves: readonly { move: string }[] }): boolean {
  return record.moves.some((m) => m.move === "ended");
}

async function waitFor<T>(fn: () => Promise<T> | T, predicate: (v: T) => boolean): Promise<T> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const value = await fn();
    if (predicate(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return fn();
}

describe("Milestone 7 delivery graphs, actions, and parity qualification", () => {
  it("builds valid save-checked graphs across all four delivery stages", () => {
    for (const stage of [1, 2, 3, 4] as const satisfies readonly DeliveryStage[]) {
      const graph = buildVorteoDeliveryGraph({
        buildsAgentId: BUILDS_AGENT_ID,
        stage,
        requiredChecks: ["changes", "format", "lint", "typecheck"],
      });
      const actions = new Set<string>(actionsRequiredForStage(stage));
      const problems = checkGraph(graph, { lookupGraph: () => undefined, actions });
      expect(problems).toEqual([]);
      expect(graph.changesFiles).toBe(true);
    }

    // Stages 1 and 2 require zero built-in actions.
    expect(actionsRequiredForStage(1)).toEqual([]);
    expect(actionsRequiredForStage(2)).toEqual([]);
    expect(actionsRequiredForStage(3)).toEqual(["merge"]);
    expect(actionsRequiredForStage(4)).toEqual([...DELIVERY_ACTIONS]);

    expect(() => buildVorteoDeliveryGraph({ buildsAgentId: "  ", stage: 1 })).toThrow(
      /buildsAgentId/,
    );
    expect(() =>
      buildVorteoDeliveryGraph({
        buildsAgentId: BUILDS_AGENT_ID,
        stage: 2,
        requiredChecks: ["@bad-check"],
      }),
    ).toThrow(/Invalid required check name/);
  });

  it("executes Stage 2 end-to-end with dynamic check/PR waits, failure repair loop, and parity match", async () => {
    const home = await mkdtemp(join(tmpdir(), "vorteo-delivery-s2-"));
    tempDirs.push(home);
    const graph = buildVorteoDeliveryGraph({
      buildsAgentId: BUILDS_AGENT_ID,
      stage: 2,
      requiredChecks: ["lint", "typecheck"],
    });

    const observedWaits: Array<{ step: string; target: string; values: Record<string, unknown> }> =
      [];
    let prepareAttempt = 0;
    let markRunEnded = () => {};
    const runEndedDone = new Promise<void>((resolve) => {
      markRunEnded = resolve;
    });

    const runs = createRunService({
      home,
      now: () => new Date("2026-12-27T18:00:00.000Z"),
      actions: new Set(),
      claimsFor: () => null,
      onProblem: (p) => {
        const detail = p.kind === "run-failed" && p.error instanceof Error ? p.error.message : "";
        throw new Error(`unexpected run problem: ${p.kind} ${detail}`);
      },
      outside: (report) => ({
        close: async () => {},
        hasBegun: async () => false,
        noticeBriefs: async () => {},
        doers: {
          agent: {
            start: async () => ({ kind: "thread", agentId: "unused" }),
            stop: async () => {},
            check: async () => {},
          },
          check: {
            start: async () => ({ kind: "command" }),
            stop: async () => {},
            check: async () => {},
          },
          you: {
            start: async () => ({ kind: "question", questionId: "unused" }),
            stop: async () => {},
            check: async () => {},
          },
          borrowed: {
            start: async (start: StepToStart) => {
              if (start.step.name === DELIVERY_STEP_NAMES.preparePr) {
                prepareAttempt += 1;
                const head = prepareAttempt === 1 ? SHA_1 : SHA_2;
                queueMicrotask(() => {
                  void report.finish(start.run.runId, {
                    ticket: start.ticket,
                    outcome: "ready",
                    result: {
                      values: { branch: "feat/demo-slice", head, pr: "1250" },
                      summary: "",
                      attachments: [],
                      commit: null,
                    },
                  });
                });
              } else if (start.step.name === DELIVERY_STEP_NAMES.mergeAndInstall) {
                queueMicrotask(() => {
                  void report.finish(start.run.runId, {
                    ticket: start.ticket,
                    outcome: "merged",
                    result: {
                      values: {
                        merge_commit: MERGE_SHA,
                        installed_commit: MERGE_SHA,
                        served_interface: "26.12.2701",
                      },
                      summary: "",
                      attachments: [],
                      commit: null,
                    },
                  });
                });
              }
              return { kind: "queue", agentId: BUILDS_AGENT_ID };
            },
            stop: async () => {},
            check: async () => {},
          },
          wait: {
            start: async (start: StepToStart) => {
              const target =
                start.step.doer.by === "command" && start.step.doer.command.kind === "wait"
                  ? start.step.doer.command.target
                  : "";
              observedWaits.push({
                step: start.step.name,
                target,
                values: { ...start.given.values },
              });
              queueMicrotask(() => {
                if (
                  start.step.name === DELIVERY_STEP_NAMES.waitChecks &&
                  start.given.values.head === SHA_1
                ) {
                  // First commit fails checks -> triggers Repeat back to Builds for repair!
                  void report.trouble(start.run.runId, start.ticket, "failed", "typecheck failed");
                  return;
                }
                void report.finish(start.run.runId, {
                  ticket: start.ticket,
                  outcome: "passed",
                  result: {
                    values: {},
                    summary: "",
                    attachments: [],
                    commit: null,
                  },
                });
              });
              return { kind: "command" };
            },
            stop: async () => {},
            check: async () => {},
          },
        },
        questions: {
          askYou: async () => {},
          runEnded: async () => {
            markRunEnded();
          },
        },
      }),
    });

    try {
      const saved = await runs.saveGraph(graph);
      expect(saved.kind).toBe("saved");
      if (saved.kind !== "saved") throw new Error("expected saved");

      const started = await runs.startRun({
        graphId: saved.graph.id,
        graphVersion: saved.graph.version,
        request: "Deliver PR #1250",
        runKey: "pr-1250",
        callerAgentId: "coordinator-1",
        directory: home,
        callerDirectory: home,
        callerRunsCommandsFreely: true,
        callerMaySendMessages: true,
      });
      expect(started).toMatchObject({ kind: "started" });
      if (started.kind !== "started") throw new Error(`expected started: ${started.kind}`);

      const finalView = await waitFor(
        () => runs.viewRun(started.runId, { agentId: "coordinator-1" }),
        (v) => v !== null && v.ended !== null,
      );
      await runEndedDone;
      expect(finalView?.ended).toBe("Done");
      expect(prepareAttempt).toBe(2);
      expect(observedWaits).toEqual([
        {
          step: DELIVERY_STEP_NAMES.waitChecks,
          target: "lint\ntypecheck\n@{head}",
          values: { branch: "feat/demo-slice", head: SHA_1, pr: "1250" },
        },
        {
          step: DELIVERY_STEP_NAMES.waitChecks,
          target: "lint\ntypecheck\n@{head}",
          values: { branch: "feat/demo-slice", head: SHA_2, pr: "1250" },
        },
        {
          step: DELIVERY_STEP_NAMES.waitMerged,
          target: "#{pr}",
          values: {
            branch: "feat/demo-slice",
            head: SHA_2,
            pr: "1250",
            merge_commit: MERGE_SHA,
            installed_commit: MERGE_SHA,
            served_interface: "26.12.2701",
          },
        },
      ]);

      const recordStore = createRunRecordStore({ home });
      const stored = await recordStore.read(started.runId);
      const observed = extractRunDeliveryEvidence(saved.graph, stored.moves);
      const parity = compareDeliveryStageEvidence(
        {
          deliveryKey: "pr-1250",
          branch: "feat/demo-slice",
          head: SHA_2,
          pr: 1250,
          checksPassed: true,
          mergeCommit: MERGE_SHA,
          installedCommit: MERGE_SHA,
          servedInterface: "26.12.2701",
        },
        observed,
        2,
      );
      expect(parity).toEqual({ matched: true, differences: [] });
    } finally {
      await runs.close();
    }
  });

  it("executes Stage 4 with out-of-date merge loop-back, tracked install wait, and rejection end", async () => {
    const home = await mkdtemp(join(tmpdir(), "vorteo-delivery-s4-"));
    tempDirs.push(home);
    const graph = buildVorteoDeliveryGraph({
      buildsAgentId: BUILDS_AGENT_ID,
      stage: 4,
      requiredChecks: ["lint"],
    });

    let prepareCalls = 0;
    let mergeCalls = 0;
    let installInspectCalls = 0;
    let installMode: "install" | "reject" = "install";
    let verifyCalls = 0;
    const submittedRequests: Array<{ idempotencyKey: string; commit: string }> = [];

    const actionPorts: DeliveryActionPorts = {
      async mergeThroughGate({ expectedHead }) {
        mergeCalls += 1;
        if (expectedHead === SHA_1) {
          return { kind: "out-of-date", reason: "PR head moved before merge." };
        }
        return { kind: "merged", mergeCommit: MERGE_SHA };
      },
      async submitInstallRequest({ idempotencyKey, commit }) {
        submittedRequests.push({ idempotencyKey, commit });
        return { requestId: `req-${submittedRequests.length}` };
      },
      async inspectInstallRequest() {
        installInspectCalls += 1;
        if (installMode === "reject") {
          return { kind: "rejected", reason: "Owner cancelled installation request." };
        }
        if (installInspectCalls === 1) {
          return { kind: "pending", reason: "Waiting for owner approval button." };
        }
        return {
          kind: "installed",
          installedCommit: MERGE_SHA,
          servedInterface: "26.12.2702",
        };
      },
    };

    const recordStore = createRunRecordStore({
      home,
      now: () => new Date("2026-12-27T18:10:00.000Z"),
    });
    let driver!: ReturnType<typeof createRunDriver>;
    const deliveryActions = createDeliveryActions({
      ports: actionPorts,
      report: {
        finish: (...args) => driver.finish(...args),
        trouble: (...args) => driver.trouble(...args),
      },
      pollIntervalMs: 10,
      onProblem: (_runId, error) => {
        throw error instanceof Error ? error : new Error(String(error));
      },
    });
    const basePorts = createRunPorts({
      loadGraph: async () => graph,
      doers: {
        agent: {
          start: async () => ({ kind: "thread", agentId: "unused" }),
          stop: async () => {},
          check: async () => {},
        },
        check: {
          start: async () => ({ kind: "command" }),
          stop: async () => {},
          check: async () => {},
        },
        you: {
          start: async () => ({ kind: "question", questionId: "unused" }),
          stop: async () => {},
          check: async () => {},
        },
        borrowed: {
          start: async (start: StepToStart) => {
            if (start.step.name === DELIVERY_STEP_NAMES.preparePr) {
              prepareCalls += 1;
              const head = prepareCalls === 1 ? SHA_1 : SHA_2;
              queueMicrotask(() => {
                void driver.finish(start.run.runId, {
                  ticket: start.ticket,
                  outcome: "ready",
                  result: {
                    values: { branch: "feat/s4", head, pr: "1260" },
                    summary: "",
                    attachments: [],
                    commit: null,
                  },
                });
              });
            } else if (start.step.name === DELIVERY_STEP_NAMES.verifyDelivery) {
              verifyCalls += 1;
              queueMicrotask(() => {
                void driver.finish(start.run.runId, {
                  ticket: start.ticket,
                  outcome: "verified",
                  result: {
                    values: {},
                    summary: "",
                    attachments: [],
                    commit: null,
                  },
                });
              });
            }
            return { kind: "queue", agentId: BUILDS_AGENT_ID };
          },
          stop: async () => {},
          check: async () => {},
        },
        wait: {
          start: async (start: StepToStart) => {
            queueMicrotask(() => {
              void driver.finish(start.run.runId, {
                ticket: start.ticket,
                outcome: "passed",
                result: {
                  values: {},
                  summary: "",
                  attachments: [],
                  commit: null,
                },
              });
            });
            return { kind: "command" };
          },
          stop: async () => {},
          check: async () => {},
        },
      },
      questions: {
        askYou: async () => {},
        runEnded: async () => {},
      },
    });
    const isActionStep = (step: StepToStart["step"] | null) =>
      step?.doer.by === "command" && step.doer.command.kind === "action";
    const ports: typeof basePorts = {
      ...basePorts,
      startStep: (start) =>
        isActionStep(start.step)
          ? Promise.resolve(deliveryActions.start(start))
          : basePorts.startStep(start),
      stopStep: (stop) =>
        isActionStep(stop.step) ? deliveryActions.stop(stop) : basePorts.stopStep(stop),
      checkStep: (check) =>
        isActionStep(check.step) ? deliveryActions.check(check) : basePorts.checkStep(check),
    };
    driver = createRunDriver({
      store: recordStore,
      ports,
      onError: (_runId, error) => {
        throw error instanceof Error ? error : new Error(String(error));
      },
    });

    try {
      await driver.start({
        format: 1,
        runId: "run-delivery-s4-happy",
        startedAt: "2026-12-27T18:10:00.000Z",
        request: "Deliver PR #1260 (Stage 4)",
        directory: home,
        fromCommit: null,
        startedBy: { agentId: "coordinator-1" },
        inner: null,
        graph: { id: graph.id, version: graph.version },
        spendingLimitTokens: null,
      });

      const happyRecord = await waitFor(() => recordStore.read("run-delivery-s4-happy"), hasEnded);
      if (!hasEnded(happyRecord)) {
        throw new Error(`Run did not end; moves=${JSON.stringify(happyRecord.moves)}`);
      }
      const observed = extractRunDeliveryEvidence(graph, happyRecord.moves);
      expect(observed.ended).toBe(true);
      expect(observed.endName).toBe("Done");
      expect(prepareCalls).toBe(2);
      expect(mergeCalls).toBe(2);
      expect(submittedRequests).toHaveLength(1);
      expect(submittedRequests[0]?.commit).toBe(MERGE_SHA);
      expect(installInspectCalls).toBe(2);
      expect(verifyCalls).toBe(1);

      expect(
        compareDeliveryStageEvidence(
          {
            deliveryKey: "pr-1260",
            branch: "feat/s4",
            head: SHA_2,
            pr: 1260,
            checksPassed: true,
            mergeCommit: MERGE_SHA,
            installedCommit: MERGE_SHA,
            servedInterface: "26.12.2702",
            installRequestId: "req-1",
          },
          observed,
          4,
        ),
      ).toEqual({ matched: true, differences: [] });

      // Rejected install ends cleanly at "Install rejected" without running Verify delivery.
      installMode = "reject";
      await driver.start({
        format: 1,
        runId: "run-delivery-s4-rejected",
        startedAt: "2026-12-27T18:11:00.000Z",
        request: "Deliver PR #1260 (rejected install)",
        directory: home,
        fromCommit: null,
        startedBy: { agentId: "coordinator-1" },
        inner: null,
        graph: { id: graph.id, version: graph.version },
        spendingLimitTokens: null,
      });
      const rejectedRecord = await waitFor(
        () => recordStore.read("run-delivery-s4-rejected"),
        hasEnded,
      );
      await driver.settled("run-delivery-s4-happy");
      await driver.settled("run-delivery-s4-rejected");
      const rejectedEvidence = extractRunDeliveryEvidence(graph, rejectedRecord.moves);
      expect(rejectedEvidence.endName).toBe("Install rejected");
      expect(verifyCalls).toBe(1);
    } finally {
      await deliveryActions.close();
    }
  });

  it("enforces the 5-consecutive-distinct-matches parity ledger and fails closed on damage or symlinks", async () => {
    const home = await mkdtemp(join(tmpdir(), "vorteo-delivery-parity-"));
    tempDirs.push(home);

    const record = (deliveryKey: string, matched: boolean, graphVersion = 2) =>
      appendDeliveryParityEntry(home, {
        recordedAt: "2026-12-27T18:00:00.000Z",
        stage: 2,
        graphId: "vorteo-delivery",
        graphVersion,
        runId: `run-${deliveryKey}`,
        deliveryKey,
        matched,
        differences: matched ? [] : ["merge commit differed"],
      });

    await record("pr-1", true);
    await record("pr-2", true);
    // Mismatch resets streak.
    await record("pr-3", false);
    for (const key of ["pr-4", "pr-5", "pr-6", "pr-7", "pr-7"]) {
      // Duplicate pr-7 counts only once.
      await record(key, true);
    }

    let entries = await readDeliveryParityLog(home, 2);
    let q = evaluateDeliveryStageQualification(entries, {
      stage: 2,
      graphId: "vorteo-delivery",
      graphVersion: 2,
    });
    expect(q.requiredMatches).toBe(REQUIRED_DELIVERY_STAGE_MATCHES);
    expect(q.consecutiveDistinctMatches).toBe(4);
    expect(q.qualified).toBe(false);
    expect(q.lastMismatch?.deliveryKey).toBe("pr-3");

    // A match on a different version does not advance version 2.
    await record("pr-other-ver", true, 3);
    entries = await readDeliveryParityLog(home, 2);
    q = evaluateDeliveryStageQualification(entries, {
      stage: 2,
      graphId: "vorteo-delivery",
      graphVersion: 2,
    });
    expect(q.qualified).toBe(false);

    // 5th distinct consecutive match on version 2 qualifies Stage 2.
    await record("pr-8", true, 2);
    entries = await readDeliveryParityLog(home, 2);
    q = evaluateDeliveryStageQualification(entries, {
      stage: 2,
      graphId: "vorteo-delivery",
      graphVersion: 2,
    });
    expect(q.consecutiveDistinctMatches).toBe(5);
    expect(q.qualified).toBe(true);

    // Corrupt line fails closed.
    const logPath = deliveryParityLogPath(home, 2);
    await writeFile(logPath, `${await readFileRaw(logPath)}not-json\n`, "utf8");
    await expect(readDeliveryParityLog(home, 2)).rejects.toThrow(/Damaged delivery parity log/);

    // Symlinked parity file fails closed.
    const symHome = await mkdtemp(join(tmpdir(), "vorteo-delivery-sym-"));
    tempDirs.push(symHome);
    const targetFile = join(symHome, "outside.jsonl");
    await writeFile(targetFile, "", "utf8");
    const symPath = deliveryParityLogPath(symHome, 1);
    await import("node:fs/promises").then(({ mkdir }) =>
      mkdir(join(symHome, "delivery-graph", "parity"), { recursive: true }),
    );
    await symlink(targetFile, symPath);
    await expect(readDeliveryParityLog(symHome, 1)).rejects.toThrow(/symlinked/i);
  });
});

async function readFileRaw(path: string): Promise<string> {
  const { readFile } = await import("node:fs/promises");
  return readFile(path, "utf8");
}
