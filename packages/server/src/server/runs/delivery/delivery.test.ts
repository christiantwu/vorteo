import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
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
  DEFAULT_DELIVERY_REQUIRED_CHECKS,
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

  it("matches .github/rulesets/main.json required checks by default", async () => {
    const repoRoot = resolvePath(dirname(fileURLToPath(import.meta.url)), "../../../../../..");
    const ruleset = JSON.parse(
      await readFile(join(repoRoot, ".github/rulesets/main.json"), "utf8"),
    ) as {
      rules: Array<{
        type: string;
        parameters?: { required_status_checks?: Array<{ context: string }> };
      }>;
    };
    const contexts =
      ruleset.rules
        .find((rule) => rule.type === "required_status_checks")
        ?.parameters?.required_status_checks?.map((c) => c.context) ?? [];
    expect([...DEFAULT_DELIVERY_REQUIRED_CHECKS]).toEqual(contexts);
    const defaultStage2 = buildVorteoDeliveryGraph({ buildsAgentId: BUILDS_AGENT_ID, stage: 2 });
    expect(checkGraph(defaultStage2, { lookupGraph: () => undefined, actions: new Set() })).toEqual(
      [],
    );
  });

  it("rejects mismatched installed commits, aborts inspection promptly on close, and prevents duplicate submissions during delayed finish", async () => {
    // 1) Mismatched installedCommit fails instead of reporting "installed"
    const troubles: string[] = [];
    const finishes: string[] = [];
    const mismatchActions = createDeliveryActions({
      ports: {
        mergeThroughGate: async () => ({ kind: "merged", mergeCommit: MERGE_SHA }),
        submitInstallRequest: async () => ({ requestId: "req-mismatch" }),
        inspectInstallRequest: async () => ({
          kind: "installed",
          installedCommit: SHA_1,
          servedInterface: "26.12.2702",
        }),
      },
      report: {
        finish: async (_runId, call) => {
          finishes.push(call.outcome);
          return { kind: "accepted", body: {} as never };
        },
        trouble: async (_runId, _ticket, _kind, summary) => {
          troubles.push(summary);
        },
      },
      onProblem: () => {},
    });
    const stage4Graph = buildVorteoDeliveryGraph({ buildsAgentId: BUILDS_AGENT_ID, stage: 4 });
    const installStep = stage4Graph.items[1]!;
    if (installStep.kind !== "step") throw new Error("expected install step");
    const runStart = {
      format: 1 as const,
      runId: "run-install-guard",
      startedAt: "2026-12-27T18:40:00.000Z",
      request: "Test install binding",
      directory: "/tmp",
      fromCommit: null,
      startedBy: { agentId: "c1" },
      inner: null,
      graph: { id: stage4Graph.id, version: stage4Graph.version },
      spendingLimitTokens: null,
    };
    const ticket = { place: "1", try: 1, attempt: 1 };
    mismatchActions.start({
      run: runStart,
      ticket,
      step: installStep,
      given: { values: { merge_commit: MERGE_SHA }, lastResults: [] },
    });
    await waitFor(
      () => troubles.length,
      (len) => len > 0,
    );
    expect(finishes).toEqual([]);
    expect(troubles[0]).toContain("does not match requested merge commit");
    await mismatchActions.close();

    // 2) Read-only inspectInstallRequest aborts promptly on close() without deadlocking
    let inspectAborted = false;
    const abortActions = createDeliveryActions({
      ports: {
        mergeThroughGate: async () => ({ kind: "merged", mergeCommit: MERGE_SHA }),
        submitInstallRequest: async () => ({ requestId: "req-hang" }),
        inspectInstallRequest: ({ signal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => {
              inspectAborted = true;
              reject(new Error("aborted"));
            });
          }),
      },
      report: {
        finish: async () => ({ kind: "accepted", body: {} as never }),
        trouble: async () => {},
      },
      onProblem: () => {},
    });
    abortActions.start({
      run: runStart,
      ticket,
      step: installStep,
      given: { values: { merge_commit: MERGE_SHA }, lastResults: [] },
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    await abortActions.close();
    expect(inspectAborted).toBe(true);

    // 3) Concurrent check() during delayed report.finish settlement does not submit twice
    let submitCount = 0;
    let releaseFinish = () => {};
    let finishEntered = () => {};
    const finishEnteredDone = new Promise<void>((resolve) => {
      finishEntered = resolve;
    });
    const delayedFinishGate = new Promise<void>((resolve) => {
      releaseFinish = resolve;
    });
    const dedupActions = createDeliveryActions({
      ports: {
        mergeThroughGate: async () => ({ kind: "merged", mergeCommit: MERGE_SHA }),
        submitInstallRequest: async () => {
          submitCount += 1;
          return { requestId: `req-${submitCount}` };
        },
        inspectInstallRequest: async () => ({
          kind: "installed",
          installedCommit: MERGE_SHA,
          servedInterface: "26.12.2702",
        }),
      },
      report: {
        finish: async () => {
          finishEntered();
          await delayedFinishGate;
          return { kind: "accepted", body: {} as never };
        },
        trouble: async () => {},
      },
      onProblem: () => {},
    });
    const startInput = {
      run: runStart,
      ticket,
      step: installStep,
      given: { values: { merge_commit: MERGE_SHA }, lastResults: [] },
    };
    dedupActions.start(startInput);
    await finishEnteredDone;
    // Recovery calls check() while report.finish is still settling.
    await dedupActions.check({ ...startInput, link: { kind: "command" } });
    releaseFinish();
    await dedupActions.close();
    expect(submitCount).toBe(1);
  });

  it("rejects spoofed Verify values, missing checks pass, skipped Verify, and malformed/racy ledger entries", async () => {
    const graph4 = buildVorteoDeliveryGraph({ buildsAgentId: BUILDS_AGENT_ID, stage: 4 });
    const spoofedMoves = [
      {
        n: 1,
        at: "2026-12-27T18:00:00.000Z",
        move: "finished" as const,
        ticket: { place: "0.0", try: 1, attempt: 1 },
        outcome: "ready",
        result: {
          summary: "",
          values: { branch: "feat/real", head: SHA_1, pr: "100" },
          commit: null,
          attachments: [],
        },
      },
      {
        n: 2,
        at: "2026-12-27T18:01:00.000Z",
        move: "finished" as const,
        ticket: { place: "0.3", try: 1, attempt: 1 },
        outcome: "merged",
        result: { summary: "", values: { merge_commit: MERGE_SHA }, commit: null, attachments: [] },
      },
      {
        n: 3,
        at: "2026-12-27T18:02:00.000Z",
        move: "finished" as const,
        ticket: { place: "1", try: 1, attempt: 1 },
        outcome: "installed",
        result: {
          summary: "",
          values: {
            installed_commit: MERGE_SHA,
            served_interface: "26.12.2702",
            install_request_id: "req-real",
          },
          commit: null,
          attachments: [],
        },
      },
      {
        n: 4,
        at: "2026-12-27T18:03:00.000Z",
        move: "finished" as const,
        ticket: { place: "3", try: 1, attempt: 1 },
        outcome: "failed",
        result: {
          summary: "Verify failed, owner carried on",
          values: { branch: "feat/spoofed", head: SHA_2, pr: "999" },
          commit: null,
          attachments: [],
        },
      },
      { n: 5, at: "2026-12-27T18:04:00.000Z", move: "ended" as const, end: "Done" },
    ];
    const extracted = extractRunDeliveryEvidence(graph4, spoofedMoves);
    // Verify delivery cannot overwrite Prepare's branch/head/pr, and failed Verify is not verified.
    expect(extracted.branch).toBe("feat/real");
    expect(extracted.head).toBe(SHA_1);
    expect(extracted.pr).toBe(100);
    expect(extracted.checksPassed).toBe(false);
    expect(extracted.verifyDeliveryPassed).toBe(false);

    const cmp = compareDeliveryStageEvidence(
      {
        deliveryKey: "pr-100",
        branch: "feat/real",
        head: SHA_1,
        pr: 100,
        checksPassed: false,
        mergeCommit: MERGE_SHA,
        installedCommit: MERGE_SHA,
        servedInterface: "26.12.2702",
        installRequestId: "   ",
      },
      extracted,
      4,
    );
    expect(cmp.matched).toBe(false);
    expect(cmp.differences.some((d) => d.includes("required-checks"))).toBe(true);
    expect(cmp.differences.some((d) => d.includes("Verify delivery"))).toBe(true);
    expect(cmp.differences.some((d) => d.includes("non-empty tracked installation"))).toBe(true);

    // Ledger hardening: reject semantic contradiction, canonicalize whitespace keys, reject missing
    // trailing newline, and serialize concurrent mismatch + match appends.
    const home = await mkdtemp(join(tmpdir(), "vorteo-delivery-ledger-r2-"));
    tempDirs.push(home);
    await expect(
      appendDeliveryParityEntry(home, {
        recordedAt: "2026-12-27T18:00:00.000Z",
        stage: 2,
        graphId: "vorteo-delivery",
        graphVersion: 2,
        runId: "r-bad",
        deliveryKey: "pr-1",
        matched: true,
        differences: ["contradictory diff"],
      }),
    ).rejects.toThrow();

    // Whitespace variants of one delivery key count only once.
    for (const key of ["pr-same", " pr-same", "pr-same ", "  pr-same  ", "\tpr-same\t"]) {
      await appendDeliveryParityEntry(home, {
        recordedAt: "2026-12-27T18:00:00.000Z",
        stage: 2,
        graphId: "vorteo-delivery",
        graphVersion: 2,
        runId: `r-${key.length}`,
        deliveryKey: key,
        matched: true,
        differences: [],
      });
    }
    const dedupQ = evaluateDeliveryStageQualification(await readDeliveryParityLog(home, 2), {
      stage: 2,
      graphId: "vorteo-delivery",
      graphVersion: 2,
    });
    expect(dedupQ.consecutiveDistinctMatches).toBe(1);
    expect(dedupQ.qualified).toBe(false);

    // Concurrent mismatch + match appends serialize cleanly so returned entries match disk.
    const [afterFirst, afterSecond] = await Promise.all([
      appendDeliveryParityEntry(home, {
        recordedAt: "2026-12-27T18:01:00.000Z",
        stage: 2,
        graphId: "vorteo-delivery",
        graphVersion: 2,
        runId: "r-mis",
        deliveryKey: "pr-mis",
        matched: false,
        differences: ["head mismatch"],
      }),
      appendDeliveryParityEntry(home, {
        recordedAt: "2026-12-27T18:02:00.000Z",
        stage: 2,
        graphId: "vorteo-delivery",
        graphVersion: 2,
        runId: "r-ok2",
        deliveryKey: "pr-ok2",
        matched: true,
        differences: [],
      }),
    ]);
    const onDisk = await readDeliveryParityLog(home, 2);
    expect(afterSecond).toEqual(onDisk);
    expect(afterFirst.length).toBe(onDisk.length - 1);
    expect(
      evaluateDeliveryStageQualification(afterSecond, {
        stage: 2,
        graphId: "vorteo-delivery",
        graphVersion: 2,
      }).consecutiveDistinctMatches,
    ).toBe(1);

    // Missing trailing newline fails closed before any append.
    const logPath = deliveryParityLogPath(home, 2);
    const current = await readFile(logPath, "utf8");
    await writeFile(logPath, current.slice(0, -1), "utf8");
    await expect(
      appendDeliveryParityEntry(home, {
        recordedAt: "2026-12-27T18:03:00.000Z",
        stage: 2,
        graphId: "vorteo-delivery",
        graphVersion: 2,
        runId: "r-after-trunc",
        deliveryKey: "pr-after-trunc",
        matched: true,
        differences: [],
      }),
    ).rejects.toThrow(/missing trailing newline/i);
  });

  it("rejects Stage 2 overwritten merge-wait PR, Stage 3 failed Install and verify carry-on, and aliased ledger path races", async () => {
    // 1. Stage 2: Prepare reports PR 12, but Merge and install overwrites pr="15" before the merge wait.
    const graph2 = buildVorteoDeliveryGraph({ buildsAgentId: BUILDS_AGENT_ID, stage: 2 });
    const stage2SpoofedPrMoves = [
      {
        n: 1,
        at: "2026-12-27T18:00:00.000Z",
        move: "finished" as const,
        ticket: { place: "0.0", try: 1, attempt: 1 },
        outcome: "ready",
        result: {
          summary: "",
          values: { branch: "feat/s2", head: SHA_1, pr: "12" },
          commit: null,
          attachments: [],
        },
      },
      {
        n: 2,
        at: "2026-12-27T18:00:30.000Z",
        move: "started" as const,
        ticket: { place: "0.1", try: 1, attempt: 1 },
        link: { kind: "wait" as const },
      },
      {
        n: 3,
        at: "2026-12-27T18:01:00.000Z",
        move: "finished" as const,
        ticket: { place: "0.1", try: 1, attempt: 1 },
        outcome: "passed",
        result: { summary: "", values: {}, commit: null, attachments: [] },
      },
      {
        n: 4,
        at: "2026-12-27T18:02:00.000Z",
        move: "finished" as const,
        ticket: { place: "1", try: 1, attempt: 1 },
        outcome: "merged",
        result: {
          summary: "",
          values: {
            merge_commit: MERGE_SHA,
            installed_commit: MERGE_SHA,
            served_interface: "26.12.2702",
            pr: "15",
          },
          commit: null,
          attachments: [],
        },
      },
      {
        n: 5,
        at: "2026-12-27T18:02:30.000Z",
        move: "started" as const,
        ticket: { place: "3", try: 1, attempt: 1 },
        link: { kind: "wait" as const },
      },
      {
        n: 6,
        at: "2026-12-27T18:03:00.000Z",
        move: "finished" as const,
        ticket: { place: "3", try: 1, attempt: 1 },
        outcome: "passed",
        result: { summary: "", values: {}, commit: null, attachments: [] },
      },
      { n: 7, at: "2026-12-27T18:03:10.000Z", move: "ended" as const, end: "Done" },
    ];
    const stage2Extracted = extractRunDeliveryEvidence(graph2, stage2SpoofedPrMoves);
    expect(stage2Extracted.pr).toBe(12);
    expect(stage2Extracted.mergeWaitPr).toBe(15);
    expect(stage2Extracted.prMergeWaitPassed).toBe(false);
    const stage2Cmp = compareDeliveryStageEvidence(
      {
        deliveryKey: "pr-12",
        branch: "feat/s2",
        head: SHA_1,
        pr: 12,
        checksPassed: true,
        mergeCommit: MERGE_SHA,
        installedCommit: MERGE_SHA,
        servedInterface: "26.12.2702",
      },
      stage2Extracted,
      2,
    );
    expect(stage2Cmp.matched).toBe(false);
    expect(stage2Cmp.differences.some((d) => d.includes("#15 instead of prepared #12"))).toBe(true);

    // 2. Stage 3: Checks and Merge pass, but Install and verify fails and owner carries on with nullable expected fields.
    const graph3 = buildVorteoDeliveryGraph({ buildsAgentId: BUILDS_AGENT_ID, stage: 3 });
    const stage3FailedInstallMoves = [
      {
        n: 1,
        at: "2026-12-27T18:00:00.000Z",
        move: "finished" as const,
        ticket: { place: "0.0", try: 1, attempt: 1 },
        outcome: "ready",
        result: {
          summary: "",
          values: { branch: "feat/s3", head: SHA_1, pr: "13" },
          commit: null,
          attachments: [],
        },
      },
      {
        n: 2,
        at: "2026-12-27T18:01:00.000Z",
        move: "finished" as const,
        ticket: { place: "0.1", try: 1, attempt: 1 },
        outcome: "passed",
        result: { summary: "", values: {}, commit: null, attachments: [] },
      },
      {
        n: 3,
        at: "2026-12-27T18:02:00.000Z",
        move: "finished" as const,
        ticket: { place: "0.3", try: 1, attempt: 1 },
        outcome: "merged",
        result: { summary: "", values: { merge_commit: MERGE_SHA }, commit: null, attachments: [] },
      },
      {
        n: 4,
        at: "2026-12-27T18:03:00.000Z",
        move: "finished" as const,
        ticket: { place: "1", try: 1, attempt: 1 },
        outcome: "failed",
        result: {
          summary: "Install failed, owner carried on",
          values: { installed_commit: "", served_interface: "" },
          commit: null,
          attachments: [],
        },
      },
      { n: 5, at: "2026-12-27T18:03:30.000Z", move: "ended" as const, end: "Done" },
    ];
    const stage3Extracted = extractRunDeliveryEvidence(graph3, stage3FailedInstallMoves);
    expect(stage3Extracted.mergeActionPassed).toBe(true);
    expect(stage3Extracted.installAndVerifyPassed).toBe(false);
    const stage3Cmp = compareDeliveryStageEvidence(
      {
        deliveryKey: "pr-13",
        branch: "feat/s3",
        head: SHA_1,
        pr: 13,
        checksPassed: true,
        mergeCommit: MERGE_SHA,
        installedCommit: null,
        servedInterface: null,
      },
      stage3Extracted,
      3,
    );
    expect(stage3Cmp.matched).toBe(false);
    expect(stage3Cmp.differences.some((d) => d.includes("Install and verify"))).toBe(true);

    // 3. Equivalent relative and absolute ledger paths serialize under the same canonical key.
    const aliasHome = await mkdtemp(join(tmpdir(), "vorteo-delivery-alias-"));
    tempDirs.push(aliasHome);
    const relativeAlias = relative(process.cwd(), aliasHome);
    for (let i = 1; i <= 4; i += 1) {
      await appendDeliveryParityEntry(aliasHome, {
        recordedAt: `2026-12-27T18:0${i}:00.000Z`,
        stage: 2,
        graphId: "vorteo-delivery",
        graphVersion: 2,
        runId: `r-seed-${i}`,
        deliveryKey: `pr-seed-${i}`,
        matched: true,
        differences: [],
      });
    }
    let firstLookupStarted!: () => void;
    const firstLookupStartedDone = new Promise<void>((resolve) => {
      firstLookupStarted = resolve;
    });
    let releaseFirstLookup!: () => void;
    const releaseFirstLookupGate = new Promise<void>((resolve) => {
      releaseFirstLookup = resolve;
    });
    const relMismatchPromise = appendDeliveryParityEntry(
      relativeAlias,
      {
        recordedAt: "2026-12-27T18:10:00.000Z",
        stage: 2,
        graphId: "vorteo-delivery",
        graphVersion: 2,
        runId: "r-alias-mis",
        deliveryKey: "pr-alias-mis",
        matched: false,
        differences: ["head mismatch"],
      },
      {
        beforeCanonicalize: async () => {
          firstLookupStarted();
          await releaseFirstLookupGate;
        },
      },
    );
    await firstLookupStartedDone;
    // Second caller arrives via absolute path while the first caller's path lookup is delayed;
    // FIFO reservation ensures the mismatch still precedes the match.
    const absMatchPromise = appendDeliveryParityEntry(aliasHome, {
      recordedAt: "2026-12-27T18:11:00.000Z",
      stage: 2,
      graphId: "vorteo-delivery",
      graphVersion: 2,
      runId: "r-alias-ok",
      deliveryKey: "pr-alias-ok",
      matched: true,
      differences: [],
    });
    // Give the event loop a tick so an unreserved caller would overtake here.
    await new Promise((resolve) => setTimeout(resolve, 25));
    releaseFirstLookup();
    const [afterRelMismatch, afterAbsMatch] = await Promise.all([
      relMismatchPromise,
      absMatchPromise,
    ]);
    const aliasOnDisk = await readDeliveryParityLog(aliasHome, 2);
    expect(afterAbsMatch).toEqual(aliasOnDisk);
    expect(afterRelMismatch.length).toBe(aliasOnDisk.length - 1);
    expect(aliasOnDisk.slice(-2).map((e) => e.deliveryKey)).toEqual([
      "pr-alias-mis",
      "pr-alias-ok",
    ]);
    const aliasQual = evaluateDeliveryStageQualification(afterAbsMatch, {
      stage: 2,
      graphId: "vorteo-delivery",
      graphVersion: 2,
    });
    expect(aliasQual.consecutiveDistinctMatches).toBe(1);
    expect(aliasQual.qualified).toBe(false);
  });
});

async function readFileRaw(path: string): Promise<string> {
  return readFile(path, "utf8");
}
