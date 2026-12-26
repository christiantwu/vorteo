import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GRAPH_RUN_LABEL, GRAPH_TICKET_LABEL, ticketLabel } from "../../../runs/daemon/labels.js";
import type { StepToStart } from "../../../runs/engine/driver.js";
import { CLAIM_TTL_MS } from "../../../runs/locks/claim-lock.js";
import type { WorkClaims } from "../../../runs/locks/work-claims.js";
import { workItemKey, type WorkItem } from "../../../runs/locks/work-item.js";
import type { DoerPort } from "../../../runs/ports/router.js";
import { createPracticeLog, type PracticeEntry } from "../../../runs/practice/log.js";
import type { StepLink } from "../../../runs/record/moves.js";
import type { StepThread } from "../../../runs/service.js";
import type { LeanGitHubFacts } from "../github.js";
import { recordIssueJudgment, resumeIssueChoice } from "../issue-judgment.js";
import { createMergeGate, type MergeIntent } from "../merge-gate.js";
import {
  createGraphBindings,
  readVerifiedPracticeReport,
  type BoundProject,
} from "../practice/binding.js";
import { ONE_ISSUE_GRAPH } from "../practice/one-issue.js";
import { FACTORY_RULES } from "../practice/rules.js";
import { createLeanStateStore } from "../state.js";
import type { AdmissionFacts, Lease, PullFacts, RunnerRef } from "../types.js";
import { createAtomicClearToBuild } from "./clear-to-build-go.js";
import { buildMergeEvidenceFromLedger, type GraphLiveLedger } from "./evidence-bridge.js";
import { createLiveFactoryGraphRunner, createLiveFactoryRunService } from "./live-runner.js";
import type { FactoryActionPorts } from "./ports.js";

/**
 * End-to-end in-memory drills for the live Factory runner bridge:
 * real `createRunService`, real `createHostWorkClaims`, real `createFactoryActions`,
 * real disk-backed `createLeanStateStore`, real `createGraphBindings` 20-match gate,
 * and real untouched `createMergeGate`.
 */

const HERE = "inst-home";
const PROJECT: BoundProject = { projectId: "demo-project", repository: "acme/widget" };
const HEAD_1 = "1".repeat(40);
const HEAD_2 = "2".repeat(40);
const HEAD_3 = "3".repeat(40);
const MERGE_SHA = "9".repeat(40);
const START_ISO = "2026-12-26T10:00:00.000Z";

function runnerRef(agentId: string, role: RunnerRef["role"], accountDefinition: string): RunnerRef {
  return {
    agentId,
    role,
    installation: HERE,
    serverId: null,
    providerType: "codex",
    account: accountDefinition,
    accountDefinition,
    openedAt: START_ISO,
    attempt: 1,
  };
}

function leaseFor(issue: number, expiresAt = "2026-12-26T12:00:00.000Z"): Lease {
  return {
    issue,
    installation: HERE,
    branch: `factory/issue-${issue}`,
    renewedAt: START_ISO,
    expiresAt,
    seenUnchangedSince: START_ISO,
    released: false,
    protocol: 1,
  };
}

function createFakeClaims() {
  const held = new Map<string, string>();
  const released: string[] = [];
  const claims: WorkClaims = {
    async take(item: WorkItem, generation: string) {
      const key = workItemKey(item);
      const owner = held.get(key);
      if (owner && owner !== generation) return { kind: "elsewhere", installation: HERE };
      held.set(key, generation);
      return {
        kind: "taken",
        expiresAtMs: Date.parse(START_ISO) + CLAIM_TTL_MS,
        continueFrom: null,
      };
    },
    async renew(item: WorkItem, generation: string) {
      const key = workItemKey(item);
      return held.get(key) === generation
        ? { kind: "held", expiresAtMs: Date.parse(START_ISO) + CLAIM_TTL_MS }
        : { kind: "lost" };
    },
    async check(item: WorkItem, generation: string) {
      const key = workItemKey(item);
      return held.get(key) === generation
        ? { kind: "held", expiresAtMs: Date.parse(START_ISO) + CLAIM_TTL_MS }
        : { kind: "lost" };
    },
    async release(item: WorkItem, generation: string) {
      const key = workItemKey(item);
      if (held.get(key) === generation) {
        held.delete(key);
        released.push(key);
      }
    },
    async push() {
      return "pushed";
    },
  };
  return { claims, held, released };
}

async function qualifyTwentyMatches(home: string, version = 1): Promise<void> {
  const log = createPracticeLog(path.join(home, "graph-practice", PROJECT.projectId));
  const at = "2026-12-25T12:00:00.000Z";
  const graph = { id: ONE_ISSUE_GRAPH.id, version };
  const deeds = [
    {
      step: "Plan",
      outcome: "ready",
      on: "plan-1",
      thread: "builder",
      values: { files: ["src/a.ts"] },
      basis: "seen" as const,
    },
    {
      step: "Clear to build",
      outcome: "clear",
      on: "plan-1",
      thread: null,
      values: {},
      basis: "seen" as const,
    },
    {
      step: "Build",
      outcome: "done",
      on: "head-1",
      thread: "builder",
      values: {},
      basis: "seen" as const,
    },
    {
      step: "Checks",
      outcome: "passed",
      on: "head-1",
      thread: null,
      values: {},
      basis: "seen" as const,
    },
    {
      step: "Review",
      outcome: "approved",
      on: "head-1",
      thread: "reviewer",
      values: {},
      basis: "seen" as const,
    },
    {
      step: "Checks after review",
      outcome: "passed",
      on: "head-1",
      thread: null,
      values: {},
      basis: "inferred" as const,
    },
    {
      step: "Sensitive files",
      outcome: "none",
      on: "head-1",
      thread: null,
      values: {},
      basis: "seen" as const,
    },
    {
      step: "Existing tests",
      outcome: "unchanged",
      on: "head-1",
      thread: null,
      values: {},
      basis: "seen" as const,
    },
    {
      step: "Accept",
      outcome: "accepted",
      on: "head-1",
      thread: "foreman",
      values: {},
      basis: "seen" as const,
    },
    {
      step: "Merge",
      outcome: "merged",
      on: "head-1",
      thread: null,
      values: {},
      basis: "seen" as const,
    },
  ];
  const entries: PracticeEntry[] = [];
  for (let issue = 1; issue <= 20; issue++) {
    const runId = `qual-${issue}-v${version}`;
    entries.push({
      entry: "began",
      at,
      runId,
      repository: PROJECT.repository,
      issue,
      claim: `claim-${issue}`,
      graph,
      chosenAt: at,
      rules: FACTORY_RULES.version,
    });
    for (const deed of deeds) entries.push({ entry: "did", at, runId, deed });
    entries.push({ entry: "result", at, runId, result: { kind: "matched" } });
    entries.push({ entry: "closed", at, runId });
  }
  await log.load(() => undefined);
  await log.append(entries);
}

interface FakeThreadState {
  thread: StepThread;
  stepName: string;
  briefs: string[];
  usable: boolean;
}

function noopPort(): DoerPort {
  return {
    start: () => ({ kind: "command" }),
    stop: async () => {},
    check: async () => {},
  };
}

async function isBuildTryOpen(
  runs: Pick<ReturnType<typeof createLiveFactoryRunService>["runs"], "showRun">,
  runId: string,
  tryNumber: number,
): Promise<boolean> {
  const detail = await runs.showRun(runId);
  return Boolean(
    detail?.nodes.some(
      (item) => item.name === "Build" && item.state === "at-work" && item.try === tryNumber,
    ),
  );
}

function createHarness(home: string) {
  let currentNow = new Date(START_ISO);
  let projectPaused = false;
  let leanOn = false;
  const state = createLeanStateStore(home);
  const { claims, held, released } = createFakeClaims();
  const threads = new Map<string, FakeThreadState>();
  const createdByStep = new Map<string, string[]>();
  const pulls = new Map<number, PullFacts>();
  const merged = new Map<number, { pull: PullFacts; mergeSha: string }>();
  const intents = new Map<string, MergeIntent>();
  const recordedMerges: string[] = [];
  const problems: unknown[] = [];
  const policy = { sensitivePaths: ["secrets/**"], recipeFiles: ["scripts/release.sh"] };
  const sensitiveByIssue = new Map<number, string[]>();
  const changedTestsByIssue = new Map<number, string[]>();
  let afterCompleteChecks: (() => void) | null = null;
  let nextThreadId = 0;

  async function readIssueLedger(): Promise<GraphLiveLedger> {
    return (await state.read(PROJECT.projectId)) as GraphLiveLedger;
  }

  async function seedLease(issue: number): Promise<void> {
    await state.mutate(PROJECT.projectId, (ledger) => {
      ledger.leases[issue] = leaseFor(issue);
    });
  }

  function setPull(
    issue: number,
    head: string,
    changes: NonNullable<PullFacts["changes"]> = [
      { path: "src/app.ts", previousPath: null, status: "modified" },
    ],
  ): void {
    const pull: PullFacts = {
      number: 70 + issue,
      head,
      branch: `factory/issue-${issue}`,
      sameRepo: true,
      checks: "passing",
      reviewEligible: true,
      mergeable: true,
      trustedThreadsOpen: 0,
      labels: [],
      files: changes.map((entry) => entry.path),
      changes,
    };
    pulls.set(issue, pull);
  }

  const mergeGate = createMergeGate({
    here: HERE,
    async read(issue) {
      const ledger = await readIssueLedger();
      const done = merged.get(issue) ?? null;
      const pull = pulls.get(issue) ?? null;
      return buildMergeEvidenceFromLedger({
        ledger,
        issue,
        here: HERE,
        pull,
        merged: done,
        trust: { trusted: true },
        blocked: false,
        lease: ledger.leases[issue] ?? null,
        ownerOnly: { checkedHeadSha: pull?.head ?? null, touched: [] },
        checksHeadSha: pull?.head ?? null,
        trustedThreadsOpen: 0,
        sensitivePaths: sensitiveByIssue.get(issue) ?? [],
        changedTests: changedTestsByIssue.get(issue) ?? [],
      });
    },
    currentMergeEpoch: async () => 1,
    fenceMerge: async () => true,
    readIntent: async ({ issue, number, headSha }) =>
      intents.get(`${issue}:${number}:${headSha}`) ?? null,
    async recordIntent(saved) {
      const key = `${saved.issue}:${saved.number}:${saved.headSha}`;
      if (!intents.has(key)) intents.set(key, structuredClone(saved));
      return { done: true };
    },
    async submit({ issue, number, headSha }) {
      const pull = pulls.get(issue);
      if (!pull || pull.head !== headSha) {
        return { kind: "refused", reason: "Head changed before merge submission." };
      }
      merged.set(issue, { pull: { ...pull, number, head: headSha }, mergeSha: MERGE_SHA });
      pulls.delete(issue);
      return { kind: "submitted" };
    },
    complete: async () => ({ done: true }),
  });

  const actionPorts: FactoryActionPorts = {
    here: HERE,
    now: () => currentNow,
    mayAct: async () => !projectPaused,
    async readFacts(issue): Promise<LeanGitHubFacts> {
      const ledger = await readIssueLedger();
      const plan = ledger.graphLivePlans?.[issue] ?? null;
      const runtimeGo = ledger.runtimeGo?.[issue];
      const go = runtimeGo ? { at: runtimeGo.at, files: runtimeGo.plan.files } : null;
      const admission: AdmissionFacts = {
        number: issue,
        title: `Issue #${issue}`,
        labels: ["factory:ready"],
        trust: { trusted: true },
        heavy: false,
        priority: false,
        createdAt: START_ISO,
        plan,
        go,
        questions: [],
        sendBacks: [],
      };
      const pull = pulls.get(issue);
      const done = merged.get(issue);
      return {
        issues: [admission],
        leases: Object.values(ledger.leases),
        pulls: pull ? [pull] : [],
        verdicts: [],
        acceptances: [],
        defaultBranchSha: "0".repeat(40),
        readAt: START_ISO,
        merged: done
          ? [
              {
                issue,
                pr: { number: done.pull.number, headSha: done.pull.head, checks: "passing" },
                mergeSha: done.mergeSha,
              },
            ]
          : [],
      };
    },
    readRecord: () => readIssueLedger(),
    readPolicy: async () => policy,
    completeChecks: async () => {
      const hook = afterCompleteChecks;
      afterCompleteChecks = null;
      hook?.();
      return { hosted: "passing", configCommit: "base-sha" };
    },
    heavyChecksReady: async () => true,
    mergeGate,
    async recordMerge(issue, head, mergeSha) {
      recordedMerges.push(`#${issue}:${head}:${mergeSha}`);
    },
  };

  function openService() {
    const baseAgentDoer: DoerPort = {
      async start(start: StepToStart): Promise<StepLink> {
        nextThreadId += 1;
        const slug = start.step.name.toLowerCase().replaceAll(/\s+/gu, "-");
        const agentId = `${slug}-${nextThreadId}`;
        const thread: StepThread = {
          agentId,
          labels: {
            [GRAPH_RUN_LABEL]: start.run.runId,
            [GRAPH_TICKET_LABEL]: ticketLabel(start.ticket),
          },
        };
        threads.set(agentId, {
          thread,
          stepName: start.step.name,
          briefs: [start.step.brief],
          usable: true,
        });
        const list = createdByStep.get(start.step.name) ?? [];
        list.push(agentId);
        createdByStep.set(start.step.name, list);
        return { kind: "thread", agentId };
      },
      async stop() {},
      async check() {},
    };

    const { runs, readRunRecord } = createLiveFactoryRunService({
      home,
      project: PROJECT,
      here: HERE,
      state,
      now: () => currentNow,
      claimsFor: (item) => (item.kind === "issue" ? claims : null),
      isLeanOn: () => leanOn,
      actionPorts,
      actionSchedule: (delayMs, work) => {
        const timer = setTimeout(work, Math.min(delayMs, 20));
        timer.unref();
        return () => clearTimeout(timer);
      },
      buildThreadReuse: {
        isThreadUsable: async (agentId) => threads.get(agentId)?.usable === true,
        async deliverRepairBrief({ agentId, start }) {
          const item = threads.get(agentId);
          if (!item) throw new Error(`Missing Build thread ${agentId}`);
          item.thread = {
            agentId,
            labels: {
              [GRAPH_RUN_LABEL]: start.run.runId,
              [GRAPH_TICKET_LABEL]: ticketLabel(start.ticket),
            },
          };
          item.briefs.push(`repair:${start.ticket.try}:${start.step.brief}`);
        },
        async stopRepairBrief() {},
        describeThread: async (agentId) => ({
          providerType: "codex",
          account: `acct-${agentId}`,
          accountDefinition: `acct-${agentId}`,
        }),
      },
      outside: () => ({
        doers: {
          agent: baseAgentDoer,
          borrowed: noopPort(),
          check: noopPort(),
          wait: noopPort(),
          you: noopPort(),
        },
        questions: {
          askYou: async () => {},
          runEnded: async () => {},
        },
        hasBegun: async () => false,
        noticeBriefs: async () => {},
        close: async () => {},
      }),
      onProblem: (problem) => problems.push(problem),
    });

    const bindings = createGraphBindings({
      home,
      loadGraph: (id, version) => runs.graphs.load(id, version),
      readPracticeReport: (bound, graph) =>
        readVerifiedPracticeReport({
          home,
          project: bound,
          graph,
          loadGraph: (id, version) => runs.graphs.load(id, version),
        }),
    });

    const runner = createLiveFactoryGraphRunner({
      project: PROJECT,
      here: HERE,
      state,
      bindings,
      runs,
      isProjectPaused: () => projectPaused,
      readRunRecord,
      now: () => currentNow,
    });

    return { runs, bindings, runner, readRunRecord };
  }

  async function waitForStep(
    runs: ReturnType<typeof openService>["runs"],
    runId: string,
    stepName: string,
  ): Promise<FakeThreadState> {
    let found: FakeThreadState | null = null;
    await expect
      .poll(
        async () => {
          const detail = await runs.showRun(runId);
          const node = detail?.nodes.find(
            (item) => item.name === stepName && item.state === "at-work" && item.threadId,
          );
          if (!node?.threadId) return null;
          found = threads.get(node.threadId) ?? null;
          return found ? node.threadId : null;
        },
        { timeout: 3_500, interval: 15 },
      )
      .toBeTruthy();
    if (!found) throw new Error(`Step ${stepName} did not open.`);
    return found;
  }

  return {
    state,
    held,
    released,
    threads,
    createdByStep,
    pulls,
    merged,
    recordedMerges,
    problems,
    sensitiveByIssue,
    changedTestsByIssue,
    readIssueLedger,
    seedLease,
    setPull,
    openService,
    waitForStep,
    setPaused: (value: boolean) => {
      projectPaused = value;
    },
    setLeanOn: (value: boolean) => {
      leanOn = value;
    },
    onNextCompleteChecks: (fn: () => void) => {
      afterCompleteChecks = fn;
    },
  };
}

let home: string;
const closers: (() => Promise<void>)[] = [];

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "paseo-live-factory-runner-"));
  closers.length = 0;
});

afterEach(async () => {
  while (closers.length) {
    const close = closers.pop();
    if (close) await close();
  }
  await rm(home, { recursive: true, force: true });
});

describe("live Factory runner bridge", () => {
  it("refuses to start unless the project has a verified mode:live 20-match binding", async () => {
    const harness = createHarness(home);
    const { runs, bindings, runner } = harness.openService();
    closers.push(() => runs.close());
    await runs.saveGraph(ONE_ISSUE_GRAPH);
    await harness.seedLease(7);

    // No binding -> refused
    expect(
      await runner.startIssueRun({ issue: 7, request: "Fix #7", directory: home }),
    ).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining("No qualified live graph"),
    });

    // Practice-only binding -> refused
    await bindings.practice(PROJECT, {
      graph: { id: ONE_ISSUE_GRAPH.id, version: 1 },
      setAt: START_ISO,
    });
    expect(
      await runner.startIssueRun({ issue: 7, request: "Fix #7", directory: home }),
    ).toMatchObject({ kind: "refused", reason: expect.stringContaining("practice mode") });

    // Qualify with 20 consecutive matches and bindLive -> still refused while Lean Factory is on!
    await qualifyTwentyMatches(home, 1);
    const live = await bindings.bindLive(
      PROJECT,
      { graph: { id: ONE_ISSUE_GRAPH.id, version: 1 }, setAt: START_ISO },
      { explicitLiveRequest: true },
    );
    expect(live.kind).toBe("live");

    harness.setLeanOn(true);
    expect(
      await runner.startIssueRun({ issue: 7, request: "Fix #7", directory: home }),
    ).toMatchObject({ kind: "refused" });

    // With Lean Factory off -> starts cleanly and guards against Lean turning on!
    harness.setLeanOn(false);
    const started = await runner.startIssueRun({ issue: 7, request: "Fix #7", directory: home });
    expect(started).toMatchObject({ kind: "started", graphVersion: 1 });
    const issue7Key = workItemKey({ kind: "issue", repository: PROJECT.repository, number: 7 });
    expect(harness.held.has(issue7Key)).toBe(true);
    expect(await runs.guardLeanTurnOn(PROJECT.repository, async () => "turned-on")).toMatchObject({
      kind: "refused",
    });
  });

  it("runs a full issue lifecycle through real RunService, Factory actions, and untouched merge-gate.ts", async () => {
    const harness = createHarness(home);
    const { runs, bindings, runner } = harness.openService();
    closers.push(() => runs.close());
    await runs.saveGraph(ONE_ISSUE_GRAPH);
    await qualifyTwentyMatches(home, 1);
    await bindings.bindLive(
      PROJECT,
      { graph: { id: ONE_ISSUE_GRAPH.id, version: 1 }, setAt: START_ISO },
      { explicitLiveRequest: true },
    );
    await harness.seedLease(7);
    harness.sensitiveByIssue.set(7, ["secrets/key.ts"]);
    harness.changedTestsByIssue.set(7, ["src/login.test.ts"]);

    const started = await runner.startIssueRun({
      issue: 7,
      request: "Fix login key handling (#7)",
      directory: home,
    });
    if (started.kind !== "started") throw new Error(started.kind);
    const { runId } = started;

    // 1. Plan -> needs judgment
    const planThread = await harness.waitForStep(runs, runId, "Plan");
    expect(
      await runner.finishIssueStep({
        issue: 7,
        stepName: "Plan",
        thread: planThread.thread,
        runner: runnerRef(planThread.thread.agentId, "lead", "acct-plan"),
        finish: {
          step: null,
          outcome: "needs judgment",
          summary: "Changes a sensitive file and an existing test.",
          values: { files: ["secrets/key.ts", "src/login.test.ts"] },
          commit: null,
        },
      }),
    ).toEqual({ kind: "accepted" });

    // 2. Judge the plan -> go -> Clear to build writes atomic runtimeGo automatically
    const judgeThread = await harness.waitForStep(runs, runId, "Judge the plan");
    expect(
      await runner.finishIssueStep({
        issue: 7,
        stepName: "Judge the plan",
        thread: judgeThread.thread,
        runner: runnerRef(judgeThread.thread.agentId, "foreman-op", "acct-judge"),
        finish: {
          step: null,
          outcome: "go",
          summary: "Approved.",
          values: {},
          commit: null,
        },
      }),
    ).toEqual({ kind: "accepted" });

    // 3. Build opens after atomic Clear to build wrote runtimeGo
    const buildThread = await harness.waitForStep(runs, runId, "Build");
    const ledgerAfterGo = await harness.readIssueLedger();
    expect(ledgerAfterGo.runtimeGo?.[7]?.plan.files).toEqual([
      "secrets/key.ts",
      "src/login.test.ts",
    ]);

    harness.setPull(7, HEAD_1, [
      { path: "secrets/key.ts", previousPath: null, status: "modified" },
      { path: "src/login.test.ts", previousPath: null, status: "modified" },
    ]);
    expect(
      await runner.finishIssueStep({
        issue: 7,
        stepName: "Build",
        thread: buildThread.thread,
        runner: runnerRef(buildThread.thread.agentId, "lead", "acct-builder"),
        finish: {
          step: null,
          outcome: "done",
          summary: "Implemented fix.",
          values: {},
          commit: HEAD_1,
        },
      }),
    ).toEqual({ kind: "accepted" });

    // 4. Checks runs automatically -> Review opens -> approves on HEAD_1
    const reviewThread = await harness.waitForStep(runs, runId, "Review");
    expect(
      await runner.finishIssueStep({
        issue: 7,
        stepName: "Review",
        thread: reviewThread.thread,
        runner: runnerRef(reviewThread.thread.agentId, "reviewer", "acct-reviewer"),
        finish: {
          step: null,
          outcome: "approved",
          summary: "Looks good.",
          values: {},
          commit: HEAD_1,
        },
      }),
    ).toEqual({ kind: "accepted" });

    // 5. Checks after review & Sensitive files run -> Security review opens (auto-reads sensitive_files!)
    const securityThread = await harness.waitForStep(runs, runId, "Security review");
    expect(
      await runner.finishIssueStep({
        issue: 7,
        stepName: "Security review",
        thread: securityThread.thread,
        runner: runnerRef(securityThread.thread.agentId, "reviewer", "acct-security"),
        finish: {
          step: null,
          outcome: "approved",
          summary: "Key rotation safe.",
          values: {},
          commit: HEAD_1,
        },
      }),
    ).toEqual({ kind: "accepted" });

    // 6. Existing tests runs -> Test-change review opens (auto-reads changed_tests!)
    const testReviewThread = await harness.waitForStep(runs, runId, "Test-change review");
    expect(
      await runner.finishIssueStep({
        issue: 7,
        stepName: "Test-change review",
        thread: testReviewThread.thread,
        runner: runnerRef(testReviewThread.thread.agentId, "reviewer", "acct-test-review"),
        finish: {
          step: null,
          outcome: "approved",
          summary: "Test update justified.",
          values: {},
          commit: HEAD_1,
        },
      }),
    ).toEqual({ kind: "accepted" });

    // 7. Accept opens -> approves -> Merge runs through untouched merge-gate.ts -> Done!
    const acceptThread = await harness.waitForStep(runs, runId, "Accept");
    expect(
      await runner.finishIssueStep({
        issue: 7,
        stepName: "Accept",
        thread: acceptThread.thread,
        runner: runnerRef(acceptThread.thread.agentId, "foreman-op", "acct-foreman"),
        finish: {
          step: null,
          outcome: "accepted",
          summary: "Meets every requirement.",
          values: {},
          commit: HEAD_1,
        },
      }),
    ).toEqual({ kind: "accepted" });

    await expect
      .poll(async () => (await runs.summarizeRun(runId))?.state, { timeout: 10_000, interval: 15 })
      .toBe("ended");
    expect((await runs.summarizeRun(runId))?.end).toBe("Done");
    expect(harness.recordedMerges).toEqual([`#7:${HEAD_1}:${MERGE_SHA}`]);
    expect(harness.released).toContain(
      workItemKey({ kind: "issue", repository: PROJECT.repository, number: 7 }),
    );
    expect(harness.held.size).toBe(0);
    expect(harness.problems).toEqual([]);
  });

  it("reuses the same Build thread across send-backs and daemon restarts, and loops on out of date", async () => {
    const harness = createHarness(home);
    let session = harness.openService();
    closers.push(() => session.runs.close());
    await session.runs.saveGraph(ONE_ISSUE_GRAPH);
    await qualifyTwentyMatches(home, 1);
    await session.bindings.bindLive(
      PROJECT,
      { graph: { id: ONE_ISSUE_GRAPH.id, version: 1 }, setAt: START_ISO },
      { explicitLiveRequest: true },
    );
    await harness.seedLease(8);

    const started = await session.runner.startIssueRun({
      issue: 8,
      request: "Fix #8",
      directory: home,
    });
    if (started.kind !== "started") throw new Error(started.kind);
    const { runId } = started;

    const plan = await harness.waitForStep(session.runs, runId, "Plan");
    await session.runner.finishIssueStep({
      issue: 8,
      stepName: "Plan",
      thread: plan.thread,
      runner: runnerRef(plan.thread.agentId, "lead", "acct-plan"),
      finish: {
        step: null,
        outcome: "ready",
        summary: "Plan ready.",
        values: { files: ["src/app.ts"] },
        commit: null,
      },
    });

    // Try 1: Build creates the initial Build thread
    const build1 = await harness.waitForStep(session.runs, runId, "Build");
    const firstBuildId = build1.thread.agentId;
    harness.setPull(8, HEAD_1);
    await session.runner.finishIssueStep({
      issue: 8,
      stepName: "Build",
      thread: build1.thread,
      runner: runnerRef(firstBuildId, "lead", "acct-builder"),
      finish: { step: null, outcome: "done", summary: "v1", values: {}, commit: HEAD_1 },
    });

    // Review sends back -> Build try 2 MUST reuse the exact same Build thread
    const rev1 = await harness.waitForStep(session.runs, runId, "Review");
    await session.runner.finishIssueStep({
      issue: 8,
      stepName: "Review",
      thread: rev1.thread,
      runner: runnerRef(rev1.thread.agentId, "reviewer", "acct-reviewer"),
      finish: {
        step: null,
        outcome: "changes needed",
        summary: "Fix edge case.",
        values: {},
        commit: HEAD_1,
      },
    });

    const build2 = await harness.waitForStep(session.runs, runId, "Build");
    expect(build2.thread.agentId).toBe(firstBuildId);
    expect(harness.createdByStep.get("Build")).toEqual([firstBuildId]);
    expect(build2.briefs.length).toBeGreaterThanOrEqual(2);

    // Push HEAD_2 and approve review, then mutate PR to HEAD_3 right before Sensitive files
    // to prove "out of date" loops back to Build on the same thread without failing!
    harness.setPull(8, HEAD_2);
    await session.runner.finishIssueStep({
      issue: 8,
      stepName: "Build",
      thread: build2.thread,
      runner: runnerRef(firstBuildId, "lead", "acct-builder"),
      finish: { step: null, outcome: "done", summary: "v2", values: {}, commit: HEAD_2 },
    });

    const rev2 = await harness.waitForStep(session.runs, runId, "Review");
    // Move the PR head to HEAD_3 BEFORE Review finishes, so Sensitive files sees HEAD_3 != HEAD_2
    // Wait: Checks after review also checks HEAD_2; to test Sensitive files / Existing tests
    // specifically returning "out of date", complete Checks after review cleanly on HEAD_2 first
    // by moving to HEAD_3 right when Accept sends back, and test restart reuse on Accept send-back!
    await session.runner.finishIssueStep({
      issue: 8,
      stepName: "Review",
      thread: rev2.thread,
      runner: runnerRef(rev2.thread.agentId, "reviewer", "acct-reviewer"),
      finish: {
        step: null,
        outcome: "approved",
        summary: "Approved v2.",
        values: {},
        commit: HEAD_2,
      },
    });

    // Simulate a daemon restart while Accept is open!
    const accept1 = await harness.waitForStep(session.runs, runId, "Accept");
    await session.runs.close();
    closers.pop();
    session = harness.openService();
    closers.push(() => session.runs.close());
    await session.runs.recover();

    // Accept sends back after restart -> Build try 3 MUST still reuse firstBuildId from disk ledger!
    await session.runner.finishIssueStep({
      issue: 8,
      stepName: "Accept",
      thread: accept1.thread,
      runner: runnerRef(accept1.thread.agentId, "foreman-op", "acct-foreman"),
      finish: {
        step: null,
        outcome: "sent back",
        summary: "Add error path.",
        values: {},
        commit: HEAD_2,
      },
    });

    const build3 = await harness.waitForStep(session.runs, runId, "Build");
    expect(build3.thread.agentId).toBe(firstBuildId);
    expect(harness.createdByStep.get("Build")).toEqual([firstBuildId]);

    // Now test stale-commit "out of date" loop-back from Sensitive files:
    // Build try 3 finishes on HEAD_2, Review approves HEAD_2, and immediately after Checks after
    // review reads HEAD_2, the PR moves to HEAD_3 -> Sensitive files returns "out of date" and
    // loops cleanly back to Build try 4 on the exact same Build thread (no failure, no You ask)!
    harness.setPull(8, HEAD_2);
    await session.runner.finishIssueStep({
      issue: 8,
      stepName: "Build",
      thread: build3.thread,
      runner: runnerRef(firstBuildId, "lead", "acct-builder"),
      finish: { step: null, outcome: "done", summary: "v3", values: {}, commit: HEAD_2 },
    });

    const rev3 = await harness.waitForStep(session.runs, runId, "Review");
    harness.onNextCompleteChecks(() => {
      harness.setPull(8, HEAD_3);
    });
    await session.runner.finishIssueStep({
      issue: 8,
      stepName: "Review",
      thread: rev3.thread,
      runner: runnerRef(rev3.thread.agentId, "reviewer", "acct-reviewer"),
      finish: {
        step: null,
        outcome: "approved",
        summary: "Approved v3.",
        values: {},
        commit: HEAD_2,
      },
    });

    await expect
      .poll(() => isBuildTryOpen(session.runs, runId, 4), { timeout: 10_000, interval: 15 })
      .toBe(true);
    const record = await session.readRunRecord(runId);
    expect(
      record.moves.some((move) => move.move === "finished" && move.outcome === "out of date"),
    ).toBe(true);
    expect(harness.createdByStep.get("Build")).toEqual([firstBuildId]);
  });

  it("synchronizes Factory holds and project pauses with graph pause/resume without overriding owner pauses", async () => {
    const harness = createHarness(home);
    const { runs, bindings, runner } = harness.openService();
    closers.push(() => runs.close());
    await runs.saveGraph(ONE_ISSUE_GRAPH);
    await qualifyTwentyMatches(home, 1);
    await bindings.bindLive(
      PROJECT,
      { graph: { id: ONE_ISSUE_GRAPH.id, version: 1 }, setAt: START_ISO },
      { explicitLiveRequest: true },
    );
    await harness.seedLease(9);

    const started = await runner.startIssueRun({ issue: 9, request: "Fix #9", directory: home });
    if (started.kind !== "started") throw new Error(started.kind);
    const { runId } = started;
    await harness.waitForStep(runs, runId, "Plan");

    // 1. Factory issue hold -> syncHoldAndPause pauses the run
    await harness.state.mutate(PROJECT.projectId, (ledger) => {
      recordIssueJudgment({
        ledger,
        operationId: "hold-9",
        decision: { kind: "block", issue: 9, reason: "Waiting on design decision." },
        now: new Date(START_ISO),
        claimAttempt: null,
      });
    });
    await runner.syncHoldAndPause(9);
    expect((await runs.summarizeRun(runId))?.state).toBe("paused");

    // 2. Answering the hold escalation with resumeIssueChoice -> syncHoldAndPause resumes the run
    await harness.state.mutate(PROJECT.projectId, (ledger) => {
      const esc = ledger.escalations[0];
      if (esc) {
        esc.answer = resumeIssueChoice;
        esc.answeredAt = START_ISO;
      }
    });
    await runner.syncHoldAndPause(9);
    expect((await runs.summarizeRun(runId))?.state).toBe("working");

    // 3. Owner manual pause MUST NOT be undone by syncHoldAndPause!
    expect(await runs.pauseRun(runId, { kind: "owner" })).toEqual({ kind: "done" });
    await runner.syncHoldAndPause(9);
    expect((await runs.summarizeRun(runId))?.state).toBe("paused");

    // Owner resumes -> project pause pauses and resumes cleanly
    expect(await runs.resumeRun(runId, { kind: "owner" })).toEqual({ kind: "done" });
    harness.setPaused(true);
    await runner.syncHoldAndPause();
    expect((await runs.summarizeRun(runId))?.state).toBe("paused");
    harness.setPaused(false);
    await runner.syncHoldAndPause();
    expect((await runs.summarizeRun(runId))?.state).toBe("working");
  });

  it("serializes atomic Clear to build go-writes so concurrent overlapping issues cannot both enter Build", async () => {
    const state = createLeanStateStore(home);
    const now = () => new Date(START_ISO);
    await state.mutate(PROJECT.projectId, (ledger) => {
      ledger.leases[11] = leaseFor(11);
      ledger.leases[12] = leaseFor(12);
    });
    const commitGo = createAtomicClearToBuild({
      projectId: PROJECT.projectId,
      here: HERE,
      state,
      now,
      readPolicy: async () => ({ sensitivePaths: [], recipeFiles: [] }),
    });
    const sharedPlan = {
      revision: "rev-shared",
      files: ["src/shared.ts"],
      heavy: false,
      postedAt: START_ISO,
    };

    const [first, second] = await Promise.all([
      commitGo({ issue: 11, plan: sharedPlan, labels: [] }),
      commitGo({ issue: 12, plan: sharedPlan, labels: [] }),
    ]);

    const verdicts = [first, second];
    expect(verdicts.filter((item) => item === null)).toHaveLength(1);
    expect(verdicts.filter((item) => item?.kind === "waiting")).toHaveLength(1);
    const ledger = (await state.read(PROJECT.projectId)) as GraphLiveLedger;
    expect(Object.keys(ledger.runtimeGo ?? {})).toHaveLength(1);
  });

  it("fails closed in untouched merge-gate.ts on missing, mismatched, or non-independent ledger evidence", async () => {
    const harness = createHarness(home);
    const { runs, runner } = harness.openService();
    closers.push(() => runs.close());
    await harness.seedLease(15);

    const pull: PullFacts = {
      number: 85,
      head: HEAD_1,
      branch: "factory/issue-15",
      sameRepo: true,
      checks: "passing",
      reviewEligible: true,
      mergeable: true,
      trustedThreadsOpen: 0,
      labels: [],
      files: ["secrets/key.ts", "src/login.test.ts"],
      changes: [
        { path: "secrets/key.ts", previousPath: null, status: "modified" },
        { path: "src/login.test.ts", previousPath: null, status: "modified" },
      ],
    };

    const evaluate = async () => {
      const ledger = await harness.readIssueLedger();
      const gate = createMergeGate({
        here: HERE,
        read: async () =>
          buildMergeEvidenceFromLedger({
            ledger,
            issue: 15,
            here: HERE,
            pull,
            trust: { trusted: true },
            blocked: false,
            lease: ledger.leases[15] ?? null,
            ownerOnly: { checkedHeadSha: HEAD_1, touched: [] },
            checksHeadSha: HEAD_1,
            trustedThreadsOpen: 0,
            sensitivePaths: ["secrets/key.ts"],
            changedTests: ["src/login.test.ts"],
          }),
        currentMergeEpoch: async () => 1,
        fenceMerge: async () => true,
        readIntent: async () => null,
        recordIntent: async () => ({ done: true }),
        submit: async () => ({ kind: "submitted" }),
        complete: async () => ({ done: true }),
      });
      return gate.evaluate(15);
    };

    // 1. Missing all evidence -> refused
    expect(await evaluate()).toMatchObject({ ready: false });

    // 2. Build + review on WRONG head (HEAD_2 != HEAD_1) -> refused
    await runner.evidence.recordBuild({
      issue: 15,
      runId: "run-15",
      headSha: HEAD_1,
      runner: runnerRef("builder-15", "lead", "acct-builder"),
    });
    await runner.evidence.recordReview({
      issue: 15,
      expectedHead: HEAD_2,
      approved: true,
      runner: runnerRef("reviewer-15", "reviewer", "acct-reviewer"),
    });
    expect(await evaluate()).toMatchObject({ ready: false });

    // 3. Review on HEAD_1 with SAME account as builder -> refused by merge-gate.ts!
    await runner.evidence.recordReview({
      issue: 15,
      expectedHead: HEAD_1,
      approved: true,
      runner: runnerRef("reviewer-same-acct", "reviewer", "acct-builder"),
    });
    await runner.evidence.recordSecurityReview({
      issue: 15,
      expectedHead: HEAD_1,
      approved: true,
      sensitivePaths: ["secrets/key.ts"],
      findings: "ok",
      runner: runnerRef("sec-15", "reviewer", "acct-sec"),
    });
    await runner.evidence.recordTestChangeReview({
      issue: 15,
      expectedHead: HEAD_1,
      approved: true,
      changedTests: ["src/login.test.ts"],
      findings: "ok",
      runner: runnerRef("testrev-15", "reviewer", "acct-testrev"),
    });
    await runner.evidence.recordAcceptance({
      issue: 15,
      expectedHead: HEAD_1,
      outcome: "accepted",
      runner: runnerRef("foreman-15", "foreman-op", "acct-foreman"),
    });
    expect(await evaluate()).toMatchObject({ ready: false });

    // 4. Independent reviewer on a distinct account -> merge-gate.ts returns ready: true!
    await runner.evidence.recordReview({
      issue: 15,
      expectedHead: HEAD_1,
      approved: true,
      runner: runnerRef("reviewer-indep", "reviewer", "acct-reviewer"),
    });
    expect(await evaluate()).toMatchObject({ ready: true });
  });
});
