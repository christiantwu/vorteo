import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  GRAPH_RUN_LABEL,
  GRAPH_TICKET_LABEL,
  stepKey,
  ticketLabel,
} from "../../../runs/daemon/labels.js";
import type { StepToCheck, StepToStart, StepToStop } from "../../../runs/engine/driver.js";
import { CLAIM_TTL_MS } from "../../../runs/locks/claim-lock.js";
import type { WorkClaims } from "../../../runs/locks/work-claims.js";
import { workItemKey, type WorkItem } from "../../../runs/locks/work-item.js";
import type { DoerPort } from "../../../runs/ports/router.js";
import { createPracticeLog, type PracticeEntry } from "../../../runs/practice/log.js";
import type { RunStart, StepLink } from "../../../runs/record/moves.js";
import { createRunService, type StepThread } from "../../../runs/service.js";
import type { LeanGitHubFacts } from "../github.js";
import { recordIssueJudgment, resumeIssueChoice } from "../issue-judgment.js";
import { createMergeGate, type MergeIntent } from "../merge-gate.js";
import { createGraphBindings, type BoundProject } from "../practice/binding.js";
import { ONE_ISSUE_GRAPH } from "../practice/one-issue.js";
import { FACTORY_RULES } from "../practice/rules.js";
import { createLeanStateStore } from "../state.js";
import type {
  AdmissionFacts,
  Lease,
  LeanStateStore,
  PullFacts,
  RunnerRef,
  RunnerRole,
} from "../types.js";
import { createBuildThreadReusePort } from "./build-thread.js";
import { createAtomicClearToBuild } from "./clear-to-build-go.js";
import {
  buildMergeEvidenceFromLedger,
  createFactoryEvidenceBridge,
  type GraphLiveLedger,
} from "./evidence-bridge.js";
import {
  createLiveFactoryGraphRunner,
  createLiveFactoryRunService,
  type LiveFactoryRunServiceHandle,
} from "./live-runner.js";
import type { FactoryActionPorts } from "./ports.js";

/**
 * End-to-end in-memory drills and B1-B7 hardening regressions for the live Factory runner bridge:
 * real `createRunService`, real `createHostWorkClaims`, real `createFactoryActions`,
 * real disk-backed `createLeanStateStore`, real `createGraphBindings` fresh-replay 20-match gate,
 * and real untouched `createMergeGate`.
 */

const HERE = "inst-home";
const PROJECT: BoundProject = { projectId: "demo-project", repository: "acme/widget" };
const HEAD_1 = "1".repeat(40);
const HEAD_2 = "2".repeat(40);
const HEAD_3 = "3".repeat(40);
const MERGE_SHA = "9".repeat(40);
const START_ISO = "2026-12-26T10:00:00.000Z";

function runnerRef(
  agentId: string,
  role: RunnerRef["role"],
  accountDefinition: string,
  overrides: Partial<RunnerRef> = {},
): RunnerRef {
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
    ...overrides,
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
  account: string;
}

function hasAgainMove(moves: readonly { move: string }[]): boolean {
  return moves.some((move) => move.move === "again");
}

function noopPort(): DoerPort {
  return {
    start: () => ({ kind: "command" }),
    stop: async () => {},
    check: async () => {},
  };
}

async function isBuildTryOpen(
  runs: Pick<LiveFactoryRunServiceHandle["runs"], "showRun">,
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

async function evaluateWithUntouchedGate(
  ledger: GraphLiveLedger,
  issue: number,
  pull: PullFacts,
  options: { sensitivePaths?: string[]; changedTests?: string[] } = {},
) {
  const gate = createMergeGate({
    here: HERE,
    read: async () =>
      buildMergeEvidenceFromLedger({
        ledger,
        issue,
        here: HERE,
        pull,
        trust: { trusted: true },
        blocked: false,
        lease: ledger.leases[issue] ?? null,
        ownerOnly: { checkedHeadSha: pull.head, touched: [] },
        checksHeadSha: pull.head,
        trustedThreadsOpen: 0,
        sensitivePaths: options.sensitivePaths ?? [],
        changedTests: options.changedTests ?? [],
        allowUnreservedStandalone: true,
      }),
    currentMergeEpoch: async () => 1,
    fenceMerge: async () => true,
    readIntent: async () => null,
    recordIntent: async () => ({ done: true }),
    submit: async () => ({ kind: "submitted" }),
    complete: async () => ({ done: true }),
  });
  return gate.evaluate(issue);
}

interface HarnessOptions {
  shouldFailMutate?: () => boolean;
  beforeMutate?: (ledger: GraphLiveLedger) => void;
  onAgentStart?: (start: StepToStart) => void;
  onAgentCheck?: () => void;
  onClaimRenew?: (item: WorkItem) => void;
  onAskYou?: (input: {
    runId: string;
    askedN: number;
    place: string;
    outcome: string;
    options: readonly string[];
    answer: (choice: "redo" | "carry-on" | "more-tries" | "skip-side") => Promise<unknown>;
  }) => void;
  wrapService?: (service: LiveFactoryRunServiceHandle) => LiveFactoryRunServiceHandle;
}

async function startUnrelatedRunInHome(home: string, claims: WorkClaims): Promise<void> {
  const otherSvc = createRunService({
    home,
    now: () => new Date(START_ISO),
    actions: new Set(),
    claimsFor: (item) => (item.kind === "issue" ? claims : null),
    outside: () => ({
      doers: {
        agent: noopPort(),
        borrowed: noopPort(),
        check: noopPort(),
        wait: noopPort(),
        you: noopPort(),
      },
      questions: { askYou: async () => {}, runEnded: async () => {} },
      hasBegun: async () => false,
      noticeBriefs: async () => {},
      close: async () => {},
    }),
    onProblem: () => {},
  });
  try {
    await otherSvc.saveGraph({
      format: 1,
      id: "unrelated-graph",
      name: "Unrelated",
      changesFiles: false,
      items: [
        {
          kind: "step",
          name: "Do",
          brief: "do",
          doer: { by: "agent-profile", profile: "p", otherAccountThan: null, oneAtATime: false },
          outcomes: [],
          again: [],
          gives: [],
          timeLimitMinutes: null,
        },
      ],
      spendingLimitTokens: null,
    });
    const started = await otherSvc.startRun({
      callerAgentId: "owner-thread",
      graphId: "unrelated-graph",
      graphVersion: 1,
      request: "unrelated",
      runKey: "unrelated-1",
      directory: home,
      callerDirectory: home,
      callerRunsCommandsFreely: false,
      callerMaySendMessages: false,
      workItem: { kind: "issue", repository: "other/repo", number: 99 },
    });
    expect(started.kind).toBe("started");
  } finally {
    await otherSvc.close();
  }
}

async function bindLiveOneIssue(
  home: string,
  runs: LiveFactoryRunServiceHandle["runs"],
  bindings: ReturnType<typeof createGraphBindings>,
): Promise<void> {
  await runs.saveGraph(ONE_ISSUE_GRAPH);
  await qualifyTwentyMatches(home, 1);
  const live = await bindings.bindLive(
    PROJECT,
    { graph: { id: ONE_ISSUE_GRAPH.id, version: 1 }, setAt: START_ISO },
    { explicitLiveRequest: true },
  );
  expect(live.kind).toBe("live");
}

function createHarness(home: string, options: HarnessOptions = {}) {
  const currentNow = new Date(START_ISO);
  let projectPaused = false;
  let leanOn = false;
  const rawState = createLeanStateStore(home);
  const state: LeanStateStore =
    options.shouldFailMutate || options.beforeMutate
      ? {
          read: (id) => rawState.read(id),
          mutate: (id, fn) => {
            if (options.shouldFailMutate?.()) {
              return Promise.reject(new Error("ledger write failed"));
            }
            return rawState.mutate(id, (raw) => {
              options.beforeMutate?.(raw as GraphLiveLedger);
              return fn(raw);
            });
          },
        }
      : rawState;
  const baseClaims = createFakeClaims();
  const { held, released } = baseClaims;
  const claims: WorkClaims = options.onClaimRenew
    ? {
        ...baseClaims.claims,
        async renew(item, generation) {
          options.onClaimRenew?.(item);
          return baseClaims.claims.renew(item, generation);
        },
      }
    : baseClaims.claims;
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
        options.onAgentStart?.(start);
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
          account: `acct-${slug}-${nextThreadId}`,
        });
        const list = createdByStep.get(start.step.name) ?? [];
        list.push(agentId);
        createdByStep.set(start.step.name, list);
        return { kind: "thread", agentId };
      },
      async stop() {},
      async check() {
        options.onAgentCheck?.();
      },
    };

    const rawService = createLiveFactoryRunService({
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
        describeThread: async (agentId) => {
          const account = threads.get(agentId)?.account ?? `acct-${agentId}`;
          return { providerType: "codex", account, accountDefinition: account };
        },
      },
      outside: (report) => ({
        doers: {
          agent: baseAgentDoer,
          borrowed: noopPort(),
          check: noopPort(),
          wait: noopPort(),
          you: noopPort(),
        },
        questions: {
          askYou: async (asked) => {
            options.onAskYou?.({
              runId: asked.run.runId,
              askedN: asked.askedN,
              place: asked.place,
              outcome: asked.outcome,
              options: asked.options,
              answer: (choice) => report.answer(asked.run.runId, asked.place, { choice }),
            });
          },
          runEnded: async () => {},
        },
        hasBegun: async () => false,
        noticeBriefs: async () => {},
        close: async () => {},
      }),
      onProblem: (problem) => problems.push(problem),
    });

    const service = options.wrapService ? options.wrapService(rawService) : rawService;

    const bindings = createGraphBindings({
      home,
      loadGraph: (id, version) => service.runs.graphs.load(id, version),
      allowLiveMode: true,
    });

    const runner = createLiveFactoryGraphRunner({
      project: PROJECT,
      here: HERE,
      state,
      bindings,
      service,
      isProjectPaused: () => projectPaused,
      async resolveRunner({ agentId, role }: { agentId: string; role: RunnerRole }) {
        const entry = threads.get(agentId);
        if (!entry) return null;
        return runnerRef(agentId, role, entry.account);
      },
      now: () => currentNow,
    });

    return { service, runs: service.runs, bindings, runner, readRunRecord: service.readRunRecord };
  }

  async function waitForStep(
    runs: LiveFactoryRunServiceHandle["runs"],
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
    rawState,
    claims,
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

    expect(
      await runner.startIssueRun({ issue: 7, request: "Fix #7", directory: home }),
    ).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining("No qualified live graph"),
    });

    await bindings.practice(PROJECT, {
      graph: { id: ONE_ISSUE_GRAPH.id, version: 1 },
      setAt: START_ISO,
    });
    expect(
      await runner.startIssueRun({ issue: 7, request: "Fix #7", directory: home }),
    ).toMatchObject({ kind: "refused", reason: expect.stringContaining("practice mode") });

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

    const planThread = await harness.waitForStep(runs, runId, "Plan");
    expect(
      await runner.finishIssueStep({
        issue: 7,
        stepName: "Plan",
        thread: planThread.thread,
        finish: {
          step: null,
          outcome: "needs judgment",
          summary: "Changes a sensitive file and an existing test.",
          values: { files: ["secrets/key.ts", "src/login.test.ts"] },
          commit: null,
        },
      }),
    ).toEqual({ kind: "accepted" });

    const judgeThread = await harness.waitForStep(runs, runId, "Judge the plan");
    expect(
      await runner.finishIssueStep({
        issue: 7,
        stepName: "Judge the plan",
        thread: judgeThread.thread,
        finish: { step: null, outcome: "go", summary: "Approved.", values: {}, commit: null },
      }),
    ).toEqual({ kind: "accepted" });

    const buildThread = await harness.waitForStep(runs, runId, "Build");
    const ledgerAfterGo = await harness.readIssueLedger();
    expect(ledgerAfterGo.runtimeGo?.[7]?.plan.files).toEqual([
      "secrets/key.ts",
      "src/login.test.ts",
    ]);
    expect(ledgerAfterGo.graphLiveGoReservations?.[7]?.status).toBe("committed");

    harness.setPull(7, HEAD_1, [
      { path: "secrets/key.ts", previousPath: null, status: "modified" },
      { path: "src/login.test.ts", previousPath: null, status: "modified" },
    ]);
    expect(
      await runner.finishIssueStep({
        issue: 7,
        stepName: "Build",
        thread: buildThread.thread,
        finish: {
          step: null,
          outcome: "done",
          summary: "Implemented fix.",
          values: {},
          commit: HEAD_1,
        },
      }),
    ).toEqual({ kind: "accepted" });

    const reviewThread = await harness.waitForStep(runs, runId, "Review");
    expect(
      await runner.finishIssueStep({
        issue: 7,
        stepName: "Review",
        thread: reviewThread.thread,
        finish: {
          step: null,
          outcome: "approved",
          summary: "Looks good.",
          values: {},
          commit: HEAD_1,
        },
      }),
    ).toEqual({ kind: "accepted" });

    const securityThread = await harness.waitForStep(runs, runId, "Security review");
    expect(
      await runner.finishIssueStep({
        issue: 7,
        stepName: "Security review",
        thread: securityThread.thread,
        finish: {
          step: null,
          outcome: "approved",
          summary: "Key rotation safe.",
          values: {},
          commit: HEAD_1,
        },
      }),
    ).toEqual({ kind: "accepted" });

    const testReviewThread = await harness.waitForStep(runs, runId, "Test-change review");
    expect(
      await runner.finishIssueStep({
        issue: 7,
        stepName: "Test-change review",
        thread: testReviewThread.thread,
        finish: {
          step: null,
          outcome: "approved",
          summary: "Test update justified.",
          values: {},
          commit: HEAD_1,
        },
      }),
    ).toEqual({ kind: "accepted" });

    const acceptThread = await harness.waitForStep(runs, runId, "Accept");
    expect(
      await runner.finishIssueStep({
        issue: 7,
        stepName: "Accept",
        thread: acceptThread.thread,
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
      .poll(async () => (await runs.summarizeRun(runId))?.state, { timeout: 3_500, interval: 15 })
      .toBe("ended");
    expect((await runs.summarizeRun(runId))?.end).toBe("Done");
    expect(harness.recordedMerges).toEqual([`#7:${HEAD_1}:${MERGE_SHA}`]);
    expect(harness.released).toContain(
      workItemKey({ kind: "issue", repository: PROJECT.repository, number: 7 }),
    );
    expect(harness.held.size).toBe(0);
    expect(harness.problems).toEqual([]);
  });

  it("reuses the same Build thread across send-backs and Factory-owned restarts, and loops on out of date", async () => {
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
      finish: {
        step: null,
        outcome: "ready",
        summary: "Plan ready.",
        values: { files: ["src/app.ts"] },
        commit: null,
      },
    });

    const build1 = await harness.waitForStep(session.runs, runId, "Build");
    const firstBuildId = build1.thread.agentId;
    harness.setPull(8, HEAD_1);
    await session.runner.finishIssueStep({
      issue: 8,
      stepName: "Build",
      thread: build1.thread,
      finish: { step: null, outcome: "done", summary: "v1", values: {}, commit: HEAD_1 },
    });

    const rev1 = await harness.waitForStep(session.runs, runId, "Review");
    await session.runner.finishIssueStep({
      issue: 8,
      stepName: "Review",
      thread: rev1.thread,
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

    harness.setPull(8, HEAD_2);
    await session.runner.finishIssueStep({
      issue: 8,
      stepName: "Build",
      thread: build2.thread,
      finish: { step: null, outcome: "done", summary: "v2", values: {}, commit: HEAD_2 },
    });

    const rev2 = await harness.waitForStep(session.runs, runId, "Review");
    await session.runner.finishIssueStep({
      issue: 8,
      stepName: "Review",
      thread: rev2.thread,
      finish: {
        step: null,
        outcome: "approved",
        summary: "Approved v2.",
        values: {},
        commit: HEAD_2,
      },
    });

    // Simulate daemon restart while Accept is open using Factory-owned runner.recover()
    const accept1 = await harness.waitForStep(session.runs, runId, "Accept");
    await session.runs.close();
    closers.pop();
    session = harness.openService();
    closers.push(() => session.runs.close());
    await session.runner.recover();

    await session.runner.finishIssueStep({
      issue: 8,
      stepName: "Accept",
      thread: accept1.thread,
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

    harness.setPull(8, HEAD_2);
    await session.runner.finishIssueStep({
      issue: 8,
      stepName: "Build",
      thread: build3.thread,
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
      finish: {
        step: null,
        outcome: "approved",
        summary: "Approved v3.",
        values: {},
        commit: HEAD_2,
      },
    });

    await expect
      .poll(() => isBuildTryOpen(session.runs, runId, 4), { timeout: 3_500, interval: 15 })
      .toBe(true);
    const record = await session.readRunRecord(runId);
    expect(
      record.moves.some((move) => move.move === "finished" && move.outcome === "out of date"),
    ).toBe(true);
    expect(harness.createdByStep.get("Build")).toEqual([firstBuildId]);
  });

  it("B1: requires verified Build bound to (runId, planRevision, head), explicit commit pins, and trusted runners", async () => {
    const state = createLeanStateStore(home);
    const bridge = createFactoryEvidenceBridge({
      projectId: PROJECT.projectId,
      here: HERE,
      state,
      now: () => new Date(START_ISO),
    });
    await state.mutate(PROJECT.projectId, (ledger) => {
      ledger.leases[15] = leaseFor(15);
    });

    const pullA: PullFacts = {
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

    // 1. Plan-only (no Build!) -> recordReview/Accept refused and merge-gate returns ready: false
    expect(
      await bridge.recordPlan({
        issue: 15,
        files: ["secrets/key.ts", "src/login.test.ts"],
        revision: "plan-v1",
      }),
    ).toEqual({ ok: true });
    expect(
      await bridge.recordReview({
        issue: 15,
        expectedHead: HEAD_1,
        reportedCommit: HEAD_1,
        approved: true,
        runner: runnerRef("rev-15", "reviewer", "acct-rev"),
      }),
    ).toMatchObject({ ok: false, reason: expect.stringContaining("No verified Build") });
    expect(
      await evaluateWithUntouchedGate(
        (await state.read(PROJECT.projectId)) as GraphLiveLedger,
        15,
        pullA,
      ),
    ).toMatchObject({ ready: false });

    // 2. Untrusted runner metadata (wrong role, foreign installation, closed runner) refused
    expect(
      await bridge.recordBuild({
        issue: 15,
        runId: "run-1",
        headSha: HEAD_1,
        planRevision: "plan-v1",
        runner: runnerRef("bad-role", "reviewer", "acct-builder"),
        allowUnreservedStandalone: true,
      }),
    ).toMatchObject({ ok: false });
    expect(
      await bridge.recordBuild({
        issue: 15,
        runId: "run-1",
        headSha: HEAD_1,
        planRevision: "plan-v1",
        runner: runnerRef("foreign", "lead", "acct-builder", { installation: "other-host" }),
        allowUnreservedStandalone: true,
      }),
    ).toMatchObject({ ok: false });

    // Record valid Build A on HEAD_1
    expect(
      await bridge.recordBuild({
        issue: 15,
        runId: "run-1",
        headSha: HEAD_1,
        planRevision: "plan-v1",
        runner: runnerRef("builder-15", "lead", "acct-builder"),
        allowUnreservedStandalone: true,
      }),
    ).toEqual({ ok: true });

    // 3. Omitted / empty reportedCommit MUST be refused on every commit-bound step!
    expect(
      await bridge.recordReview({
        issue: 15,
        expectedHead: HEAD_1,
        reportedCommit: null,
        approved: true,
        runner: runnerRef("rev-15", "reviewer", "acct-rev"),
      }),
    ).toMatchObject({ ok: false });
    expect(
      await bridge.recordSecurityReview({
        issue: 15,
        expectedHead: HEAD_1,
        reportedCommit: "",
        approved: true,
        sensitivePaths: ["secrets/key.ts"],
        findings: "ok",
        runner: runnerRef("sec-15", "reviewer", "acct-sec"),
      }),
    ).toMatchObject({ ok: false });
    expect(
      await bridge.recordAcceptance({
        issue: 15,
        expectedHead: HEAD_1,
        reportedCommit: undefined,
        outcome: "accepted",
        runner: runnerRef("foreman-15", "foreman-op", "acct-foreman"),
      }),
    ).toMatchObject({ ok: false });

    // 4. Closed runner cannot be revived!
    await state.mutate(PROJECT.projectId, (ledger) => {
      ledger.runners["closed-rev"] = {
        ...runnerRef("closed-rev", "reviewer", "acct-closed"),
        issue: 15,
        closedAt: START_ISO,
        closeReason: "done",
      };
    });
    expect(
      await bridge.recordReview({
        issue: 15,
        expectedHead: HEAD_1,
        reportedCommit: HEAD_1,
        approved: true,
        runner: runnerRef("closed-rev", "reviewer", "acct-closed"),
      }),
    ).toMatchObject({ ok: false, reason: expect.stringContaining("closed") });

    // 5. Same-account reviewer refused by untouched merge-gate.ts, independent reviewer accepted
    expect(
      await bridge.recordReview({
        issue: 15,
        expectedHead: HEAD_1,
        reportedCommit: HEAD_1,
        approved: true,
        runner: runnerRef("rev-same", "reviewer", "acct-builder"),
      }),
    ).toEqual({ ok: true });
    expect(
      await bridge.recordSecurityReview({
        issue: 15,
        expectedHead: HEAD_1,
        reportedCommit: HEAD_1,
        approved: true,
        sensitivePaths: ["secrets/key.ts"],
        findings: "ok",
        runner: runnerRef("sec-15", "reviewer", "acct-sec"),
      }),
    ).toEqual({ ok: true });
    expect(
      await bridge.recordTestChangeReview({
        issue: 15,
        expectedHead: HEAD_1,
        reportedCommit: HEAD_1,
        approved: true,
        changedTests: ["src/login.test.ts"],
        findings: "ok",
        runner: runnerRef("test-15", "reviewer", "acct-test"),
      }),
    ).toEqual({ ok: true });
    expect(
      await bridge.recordAcceptance({
        issue: 15,
        expectedHead: HEAD_1,
        reportedCommit: HEAD_1,
        outcome: "accepted",
        runner: runnerRef("foreman-15", "foreman-op", "acct-foreman"),
      }),
    ).toEqual({ ok: true });
    expect(
      await evaluateWithUntouchedGate(
        (await state.read(PROJECT.projectId)) as GraphLiveLedger,
        15,
        pullA,
        {
          sensitivePaths: ["secrets/key.ts"],
          changedTests: ["src/login.test.ts"],
        },
      ),
    ).toMatchObject({ ready: false });

    expect(
      await bridge.recordReview({
        issue: 15,
        expectedHead: HEAD_1,
        reportedCommit: HEAD_1,
        approved: true,
        runner: runnerRef("rev-indep", "reviewer", "acct-rev"),
      }),
    ).toEqual({ ok: true });
    expect(
      await evaluateWithUntouchedGate(
        (await state.read(PROJECT.projectId)) as GraphLiveLedger,
        15,
        pullA,
        {
          sensitivePaths: ["secrets/key.ts"],
          changedTests: ["src/login.test.ts"],
        },
      ),
    ).toMatchObject({ ready: true });

    // 6. Recording a second Build for another run/worker/SHA B invalidates head A!
    expect(
      await bridge.recordBuild({
        issue: 15,
        runId: "run-2",
        headSha: HEAD_2,
        planRevision: "plan-v2",
        runner: runnerRef("builder-15-b", "lead", "acct-builder-2"),
        allowUnreservedStandalone: true,
      }),
    ).toEqual({ ok: true });
    expect(
      await evaluateWithUntouchedGate(
        (await state.read(PROJECT.projectId)) as GraphLiveLedger,
        15,
        pullA,
        {
          sensitivePaths: ["secrets/key.ts"],
          changedTests: ["src/login.test.ts"],
        },
      ),
    ).toMatchObject({ ready: false });
  });

  it("B2: keeps accepted graph finish authoritative before committing Factory evidence and rejects wrong stepName", async () => {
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
    await harness.seedLease(20);

    const started = await runner.startIssueRun({ issue: 20, request: "Fix #20", directory: home });
    if (started.kind !== "started") throw new Error(started.kind);
    const plan = await harness.waitForStep(runs, started.runId, "Plan");

    // 1. Invalid outcome -> refused, ZERO ledger mutation
    expect(
      await runner.finishIssueStep({
        issue: 20,
        stepName: "Plan",
        thread: plan.thread,
        finish: {
          step: null,
          outcome: "not-a-real-outcome",
          summary: "bad",
          values: { files: ["src/a.ts"] },
          commit: null,
        },
      }),
    ).toMatchObject({ kind: "refused" });
    expect((await harness.readIssueLedger()).graphLivePlans?.[20]).toBeUndefined();

    // 2. Wrong stepName with valid Plan thread labels -> refused, NEVER advances Plan!
    expect(
      await runner.finishIssueStep({
        issue: 20,
        stepName: "Accept",
        thread: plan.thread,
        finish: {
          step: null,
          outcome: "ready",
          summary: "sneaky",
          values: { files: ["src/a.ts"] },
          commit: null,
        },
      }),
    ).toMatchObject({ kind: "refused" });
    expect((await harness.readIssueLedger()).graphLivePlans?.[20]).toBeUndefined();
    const viewAfterSneaky = await runs.viewRun(started.runId, plan.thread);
    expect(viewAfterSneaky?.atWork.map((item) => item.step)).toEqual(["Plan"]);

    // 3. Concurrent finishes on same ticket -> serialized: winner commits, loser sees already & leaves winner intact
    const [first, second] = await Promise.all([
      runner.finishIssueStep({
        issue: 20,
        stepName: "Plan",
        thread: plan.thread,
        finish: {
          step: null,
          outcome: "ready",
          summary: "winner",
          values: { files: ["src/winner.ts"] },
          commit: null,
        },
      }),
      runner.finishIssueStep({
        issue: 20,
        stepName: "Plan",
        thread: plan.thread,
        finish: {
          step: null,
          outcome: "needs judgment",
          summary: "loser",
          values: { files: ["src/loser.ts"] },
          commit: null,
        },
      }),
    ]);
    expect(first).toEqual({ kind: "accepted" });
    expect(second).toEqual({ kind: "already", outcome: "ready" });
    expect((await harness.readIssueLedger()).graphLivePlans?.[20]?.files).toEqual([
      "src/winner.ts",
    ]);
  });

  it("B3: namespaces service runId per project/repo/issue and verifies existing record on already", async () => {
    const harness = createHarness(home);
    const { service, runs, bindings, runner } = harness.openService();
    closers.push(() => runs.close());
    await runs.saveGraph(ONE_ISSUE_GRAPH);
    await qualifyTwentyMatches(home, 1);
    await bindings.bindLive(
      PROJECT,
      { graph: { id: ONE_ISSUE_GRAPH.id, version: 1 }, setAt: START_ISO },
      { explicitLiveRequest: true },
    );
    await harness.seedLease(21);
    await harness.seedLease(22);

    const r1 = await runner.startIssueRun({
      issue: 21,
      request: "Fix #21",
      directory: home,
      runKey: "shared",
    });
    const r2 = await runner.startIssueRun({
      issue: 22,
      request: "Fix #22",
      directory: home,
      runKey: "shared",
    });
    if (r1.kind !== "started" || r2.kind !== "started") throw new Error("Expected both started.");
    expect(r2.runId).not.toBe(r1.runId);

    // Stopping issue 22 stops ONLY issue 22; issue 21 stays working!
    expect(await runner.stopIssueRun(22)).toEqual({ kind: "stopping" });
    await expect
      .poll(async () => (await runs.summarizeRun(r2.runId))?.state, {
        timeout: 3_500,
        interval: 15,
      })
      .toBe("ended");
    expect((await runs.summarizeRun(r1.runId))?.state).toBe("working");

    // Defense-in-depth: mocked `already` pointing at issue 21's runId for issue 23 is REFUSED!
    const spoofedService: LiveFactoryRunServiceHandle = {
      ...service,
      runs: {
        ...service.runs,
        startServiceRun: async () => ({ kind: "already", runId: r1.runId }),
      },
    };
    const spoofedRunner = createLiveFactoryGraphRunner({
      project: PROJECT,
      here: HERE,
      state: harness.state,
      bindings,
      service: spoofedService,
      isProjectPaused: () => false,
      resolveRunner: async () => null,
      now: () => new Date(START_ISO),
    });
    expect(
      await spoofedRunner.startIssueRun({ issue: 23, request: "Fix #23", directory: home }),
    ).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining("different repository or issue"),
    });
    expect(await runner.runOfIssue(23)).toBeNull();
  });

  it("B4: ties Factory pause ownership to the exact durable pause move and survives crashes/refusals", async () => {
    const harness = createHarness(home);
    const { service, runs, bindings, runner } = harness.openService();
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

    // 1. Factory pauses on hold -> records exact pause moveN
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
    const firstPauseN = (await runner.runOfIssue(9))?.factoryPauseMoveN;
    expect(typeof firstPauseN).toBe("number");

    // 2. Hold clears, owner manually resumes AND re-pauses -> syncHoldAndPause MUST NOT resume owner's pause!
    await harness.state.mutate(PROJECT.projectId, (ledger) => {
      ledger.escalations[0]!.answer = resumeIssueChoice;
      ledger.escalations[0]!.answeredAt = START_ISO;
    });
    expect(await runs.resumeRun(runId, { kind: "owner" })).toEqual({ kind: "done" });
    expect(await runs.pauseRun(runId, { kind: "owner" })).toEqual({ kind: "done" });
    await runner.syncHoldAndPause(9);
    expect((await runs.summarizeRun(runId))?.state).toBe("paused");
    expect((await runner.runOfIssue(9))?.factoryPauseMoveN).toBeNull();

    // 3. Owner resumes -> simulate crash between Factory pauseRun() and recording factoryPauseMoveN
    expect(await runs.resumeRun(runId, { kind: "owner" })).toEqual({ kind: "done" });
    await harness.state.mutate(PROJECT.projectId, (raw) => {
      const rec = (raw as GraphLiveLedger).graphLiveRuns?.[9];
      if (rec) {
        rec.pendingFactoryPause = true;
        rec.factoryPauseMoveN = null;
      }
    });
    await runs.pauseRun(runId, { kind: "service", service: "lean-factory" });
    await runner.syncHoldAndPause(9);
    expect((await runs.summarizeRun(runId))?.state).toBe("working");
    expect((await runner.runOfIssue(9))?.factoryPauseMoveN).toBeNull();

    // 4. Failed/refused resumeRun() MUST NOT clear factoryPauseMoveN!
    harness.setPaused(true);
    await runner.syncHoldAndPause(9);
    const heldPauseN = (await runner.runOfIssue(9))?.factoryPauseMoveN;
    expect(typeof heldPauseN).toBe("number");
    harness.setPaused(false);
    const failingResumeRunner = createLiveFactoryGraphRunner({
      project: PROJECT,
      here: HERE,
      state: harness.state,
      bindings,
      service: {
        ...service,
        runs: { ...service.runs, resumeRun: async () => ({ kind: "refused", reason: "busy" }) },
      },
      isProjectPaused: () => false,
      resolveRunner: async () => null,
      now: () => new Date(START_ISO),
    });
    await failingResumeRunner.syncHoldAndPause(9);
    expect((await runner.runOfIssue(9))?.factoryPauseMoveN).toBe(heldPauseN);

    // Real sync succeeds cleanly afterward
    await runner.syncHoldAndPause(9);
    expect((await runs.summarizeRun(runId))?.state).toBe("working");
  });

  it("B5: hides raw runs.recover() and enforces current live qualification, holds, and stranded starts in runner.recover()", async () => {
    const harness = createHarness(home);
    let session = harness.openService();
    closers.push(() => session.runs.close());
    expect("recover" in session.runs).toBe(false);

    await session.runs.saveGraph(ONE_ISSUE_GRAPH);
    await qualifyTwentyMatches(home, 1);
    await session.bindings.bindLive(
      PROJECT,
      { graph: { id: ONE_ISSUE_GRAPH.id, version: 1 }, setAt: START_ISO },
      { explicitLiveRequest: true },
    );
    await harness.seedLease(30);

    const started = await session.runner.startIssueRun({
      issue: 30,
      request: "Fix #30",
      directory: home,
    });
    if (started.kind !== "started") throw new Error(started.kind);
    const { runId } = started;
    const plan = await harness.waitForStep(session.runs, runId, "Plan");
    await session.runner.finishIssueStep({
      issue: 30,
      stepName: "Plan",
      thread: plan.thread,
      finish: {
        step: null,
        outcome: "needs judgment",
        summary: "Plan",
        values: { files: ["src/app.ts"] },
        commit: null,
      },
    });
    await harness.waitForStep(session.runs, runId, "Judge the plan");

    // Simulate crash: close daemon, remove graphLiveRuns[30] (stranded run!), AND revoke live binding!
    await session.runs.close();
    closers.pop();
    await harness.state.mutate(PROJECT.projectId, (raw) => {
      delete (raw as GraphLiveLedger).graphLiveRuns?.[30];
    });
    await session.bindings.remove(PROJECT.projectId);
    const createdBeforeRecover = harness.threads.size;

    session = harness.openService();
    closers.push(() => session.runs.close());
    await session.runner.recover();

    // Stranded run was discovered & registered, paused cleanly, and ZERO new threads dispatched!
    expect((await session.runner.runOfIssue(30))?.runId).toBe(runId);
    expect((await session.runs.summarizeRun(runId))?.state).toBe("paused");
    expect(harness.threads.size).toBe(createdBeforeRecover);
  });

  it("B6: tracks pending vs committed go reservations and rejects malformed lease timestamps", async () => {
    const state = createLeanStateStore(home);
    const now = () => new Date(START_ISO);
    await state.mutate(PROJECT.projectId, (ledger) => {
      ledger.leases[11] = leaseFor(11);
      ledger.leases[12] = leaseFor(12);
      ledger.leases[13] = leaseFor(13, "not-a-valid-timestamp");
      ledger.runtimePlanApproval = {
        11: {
          revision: "rev-shared",
          files: ["secrets/shared.ts"],
          heavy: false,
          postedAt: START_ISO,
        },
      };
    });

    // 1. Concurrent overlapping-file serialization
    const sharedPlan = {
      revision: "rev-plain",
      files: ["src/shared.ts"],
      heavy: false,
      postedAt: START_ISO,
    };
    const plainCommit = createAtomicClearToBuild({
      projectId: PROJECT.projectId,
      here: HERE,
      state,
      now,
      readPolicy: async () => ({ sensitivePaths: [], recipeFiles: [] }),
    });
    const [first, second] = await Promise.all([
      plainCommit({ issue: 11, plan: sharedPlan, labels: [] }),
      plainCommit({ issue: 12, plan: sharedPlan, labels: [] }),
    ]);
    expect([first, second].filter((item) => item === null)).toHaveLength(1);
    expect([first, second].filter((item) => item?.kind === "waiting")).toHaveLength(1);

    // 2. Malformed lease expiresAt fails closed!
    expect(await plainCommit({ issue: 13, plan: sharedPlan, labels: [] })).toMatchObject({
      kind: "failed",
      reason: expect.stringContaining("live lease"),
    });

    // 3. Pending vs committed reservation when afterGoWritten throws and overlap/approval changes
    await state.mutate(PROJECT.projectId, (ledger) => {
      delete ledger.runtimeGo;
      delete (ledger as GraphLiveLedger).graphLiveGoReservations;
      ledger.leases[14] = leaseFor(14);
      ledger.runtimePlanApproval = {
        14: { revision: "rev-14", files: ["secrets/a.ts"], heavy: false, postedAt: START_ISO },
      };
    });
    let mirrorShouldFail = true;
    let mirrorCalls = 0;
    let externalOverlap = false;
    const plan14 = {
      revision: "rev-14",
      files: ["secrets/a.ts"],
      heavy: false,
      postedAt: START_ISO,
    };
    const commit14 = createAtomicClearToBuild({
      projectId: PROJECT.projectId,
      here: HERE,
      state,
      now,
      readPolicy: async () => ({ sensitivePaths: ["secrets/**"], recipeFiles: [] }),
      readAdmissions: async (): Promise<AdmissionFacts[]> =>
        externalOverlap
          ? [
              {
                number: 99,
                title: "#99",
                labels: [],
                trust: { trusted: true },
                heavy: false,
                priority: false,
                createdAt: START_ISO,
                plan: null,
                go: { at: START_ISO, files: ["secrets/a.ts"] },
                questions: [],
                sendBacks: [],
              },
            ]
          : [],
      afterGoWritten: async () => {
        mirrorCalls += 1;
        if (mirrorShouldFail) throw new Error("GitHub comment failed");
      },
    });

    await expect(commit14({ issue: 14, plan: plan14, labels: [] })).rejects.toThrow(
      "GitHub comment failed",
    );
    expect(
      ((await state.read(PROJECT.projectId)) as GraphLiveLedger).graphLiveGoReservations?.[14]
        ?.status,
    ).toBe("pending");

    // Retry while external overlap exists -> MUST return waiting (NOT clear!) and clear pending go
    mirrorShouldFail = false;
    externalOverlap = true;
    expect(await commit14({ issue: 14, plan: plan14, labels: [] })).toMatchObject({
      kind: "waiting",
    });
    expect(
      ((await state.read(PROJECT.projectId)) as GraphLiveLedger).graphLiveGoReservations?.[14],
    ).toBeUndefined();

    // Retry once overlap clears -> runs afterGoWritten, commits, and subsequent retry is idempotent!
    externalOverlap = false;
    expect(await commit14({ issue: 14, plan: plan14, labels: [] })).toBeNull();
    expect(
      ((await state.read(PROJECT.projectId)) as GraphLiveLedger).graphLiveGoReservations?.[14]
        ?.status,
    ).toBe("committed");
    const callsAfterCommit = mirrorCalls;
    expect(await commit14({ issue: 14, plan: plan14, labels: [] })).toBeNull();
    expect(mirrorCalls).toBe(callsAfterCommit);
  });

  it("B7: scopes Build thread reuse to (runId, repo, issue), routes original check/stop to base, and stops leaked workers on persist failure", async () => {
    const state = createLeanStateStore(home);
    let created = 0;
    let baseChecks = 0;
    let baseStops = 0;
    let repairChecks = 0;
    let repairStops = 0;
    const usable = new Set<string>();

    const baseAgent: DoerPort = {
      async start() {
        created += 1;
        const agentId = `build-worker-${created}`;
        usable.add(agentId);
        return { kind: "thread", agentId };
      },
      async check() {
        baseChecks += 1;
      },
      async stop() {
        baseStops += 1;
      },
    };

    const port = createBuildThreadReusePort({
      projectId: PROJECT.projectId,
      state,
      baseAgentDoer: baseAgent,
      isThreadUsable: async (id) => usable.has(id),
      deliverRepairBrief: async () => {},
      checkRepairBrief: async () => {
        repairChecks += 1;
      },
      stopRepairBrief: async () => {
        repairStops += 1;
      },
      now: () => new Date(START_ISO),
    });

    const makeRun = (runId: string, repository = PROJECT.repository): RunStart => ({
      format: 1,
      runId,
      startedAt: START_ISO,
      request: "r",
      directory: home,
      fromCommit: null,
      startedBy: { kind: "service", service: "lean-factory" },
      inner: null,
      graph: { id: ONE_ISSUE_GRAPH.id, version: 1 },
      spendingLimitTokens: null,
      workItem: { kind: "issue", repository, number: 7 },
    });
    const buildStep = {
      kind: "step" as const,
      name: "Build",
      brief: "build",
      doer: {
        by: "agent-profile" as const,
        profile: "p",
        otherAccountThan: null,
        oneAtATime: false,
      },
      outcomes: [],
      again: [],
      gives: [],
      timeLimitMinutes: null,
    };
    const given = {
      lastResults: [],
      sidesWithout: [],
      againResult: null,
      values: {},
      outcomes: ["done"],
    };
    const t1 = { place: "1.0", try: 1, attempt: 1 };
    const t2 = { place: "1.0", try: 2, attempt: 2 };

    // 1. Original Build ticket check() and stop() delegate to baseAgentDoer
    const runA = makeRun("run-A");
    const link1 = await port.start({ run: runA, ticket: t1, step: buildStep, given });
    await port.check({ run: runA, ticket: t1, step: buildStep, given, link: link1 } as StepToCheck);
    await port.stop({
      run: runA,
      ticket: t1,
      step: buildStep,
      link: link1,
      why: "stop",
    } as StepToStop);
    expect(baseChecks).toBe(1);
    expect(baseStops).toBe(1);
    expect(repairChecks).toBe(0);
    expect(repairStops).toBe(0);

    // 2. Repair ticket in SAME run reuses worker and routes check/stop to repair hooks
    const link2 = await port.start({ run: runA, ticket: t2, step: buildStep, given });
    expect(link2).toEqual(link1);
    await port.check({ run: runA, ticket: t2, step: buildStep, given, link: link2 } as StepToCheck);
    await port.stop({
      run: runA,
      ticket: t2,
      step: buildStep,
      link: link2,
      why: "stop",
    } as StepToStop);
    expect(repairChecks).toBe(1);
    expect(repairStops).toBe(1);

    // 3. Archived/missing repair thread on check() falls back to baseAgentDoer.check
    if (link2.kind === "thread") usable.delete(link2.agentId);
    await port.check({ run: runA, ticket: t2, step: buildStep, given, link: link2 } as StepToCheck);
    expect(baseChecks).toBe(2);

    // 4. Different runId or different repository MUST NOT reuse run-A's thread!
    if (link1.kind === "thread") usable.add(link1.agentId);
    const linkRunB = await port.start({
      run: makeRun("run-B"),
      ticket: t1,
      step: buildStep,
      given,
    });
    expect(linkRunB).not.toEqual(link1);
    const linkOtherRepo = await port.start({
      run: makeRun("run-A", "other/repo"),
      ticket: t1,
      step: buildStep,
      given,
    });
    expect(linkOtherRepo).not.toEqual(link1);

    // 5. Persistence failure stops newly created worker instead of leaking it!
    const failingPort = createBuildThreadReusePort({
      projectId: PROJECT.projectId,
      state: {
        read: (id) => state.read(id),
        mutate: async () => {
          throw new Error("disk full");
        },
      },
      baseAgentDoer: baseAgent,
      isThreadUsable: async () => false,
      deliverRepairBrief: async () => {},
      now: () => new Date(START_ISO),
    });
    const stopsBefore = baseStops;
    await expect(
      failingPort.start({ run: makeRun("run-fail"), ticket: t1, step: buildStep, given }),
    ).rejects.toThrow("disk full");
    expect(baseStops).toBe(stopsBefore + 1);
  });

  it("R1: refuses invalid Plan paths before finish and withholds ALL dependent steps when evidence commit fails or returns !ok", async () => {
    let failWrites = false;
    let wipePlanOnNextMutate = false;
    const harness = createHarness(home, {
      shouldFailMutate: () => failWrites,
      beforeMutate: (ledger) => {
        if (wipePlanOnNextMutate) {
          wipePlanOnNextMutate = false;
          if (ledger.graphLivePlans) delete ledger.graphLivePlans[3];
        }
      },
    });
    await harness.rawState.mutate(PROJECT.projectId, (ledger) => {
      ledger.leases[1] = leaseFor(1);
      ledger.leases[2] = leaseFor(2);
      ledger.leases[3] = leaseFor(3);
    });

    const first = harness.openService();
    closers.push(() => first.runs.close());
    await bindLiveOneIssue(home, first.runs, first.bindings);

    // 1. Invalid repository-relative path refused BEFORE runs.finishStep accepts Plan
    const s1 = await first.runner.startIssueRun({ issue: 1, request: "r1-bad", directory: home });
    if (s1.kind !== "started") throw new Error(s1.kind);
    const plan1 = await harness.waitForStep(first.runs, s1.runId, "Plan");
    const badPath = await first.runner.finishIssueStep({
      issue: 1,
      stepName: "Plan",
      thread: plan1.thread,
      finish: {
        step: null,
        outcome: "ready",
        summary: "invalid path",
        values: { files: ["../invalid"] },
        commit: null,
      },
    });
    expect(badPath.kind).toBe("refused");
    const rec1 = await first.readRunRecord(s1.runId);
    expect(rec1.moves.some((m) => m.move === "finished")).toBe(false);

    // 2. Throwing ledger write on Plan ("needs judgment") keeps Judge the plan (agent step!) withheld
    const s2 = await first.runner.startIssueRun({ issue: 2, request: "r1-throw", directory: home });
    if (s2.kind !== "started") throw new Error(s2.kind);
    const plan2 = await harness.waitForStep(first.runs, s2.runId, "Plan");
    failWrites = true;
    await expect(
      first.runner.finishIssueStep({
        issue: 2,
        stepName: "Plan",
        thread: plan2.thread,
        finish: {
          step: null,
          outcome: "needs judgment",
          summary: "needs judge",
          values: { files: ["src/a.ts"] },
          commit: null,
        },
      }),
    ).rejects.toThrow("ledger write failed");
    await new Promise((r) => setTimeout(r, 60));
    expect(harness.createdByStep.get("Judge the plan") ?? []).toEqual([]);
    expect(first.service.bridge.hasEvidencePending(s2.runId)).toBe(true);

    // 3. Non-throwing !verdict.ok refusal on Judge the plan ("go") keeps Clear to build withheld
    failWrites = false;
    const s3 = await first.runner.startIssueRun({
      issue: 3,
      request: "r1-verdict",
      directory: home,
    });
    if (s3.kind !== "started") throw new Error(s3.kind);
    const plan3 = await harness.waitForStep(first.runs, s3.runId, "Plan");
    expect(
      await first.runner.finishIssueStep({
        issue: 3,
        stepName: "Plan",
        thread: plan3.thread,
        finish: {
          step: null,
          outcome: "needs judgment",
          summary: "needs judge",
          values: { files: ["src/c.ts"] },
          commit: null,
        },
      }),
    ).toEqual({ kind: "accepted" });
    const judge3 = await harness.waitForStep(first.runs, s3.runId, "Judge the plan");
    wipePlanOnNextMutate = true;
    const verdictRefused = await first.runner.finishIssueStep({
      issue: 3,
      stepName: "Judge the plan",
      thread: judge3.thread,
      finish: { step: null, outcome: "go", summary: "go", values: {}, commit: null },
    });
    expect(verdictRefused.kind).toBe("refused");
    expect(first.service.bridge.hasEvidencePending(s3.runId)).toBe(true);
    await new Promise((r) => setTimeout(r, 60));
    const rec3 = await first.readRunRecord(s3.runId);
    expect(rec3.moves.filter((m) => m.move === "about-to-start")).toHaveLength(2);

    // 4. Restart while ledger writes STILL fail -> Judge the plan for issue #2 stays withheld!
    await first.runs.close();
    failWrites = true;
    const second = harness.openService();
    closers.push(() => second.runs.close());
    await second.runner.recover();
    await new Promise((r) => setTimeout(r, 60));
    expect(harness.createdByStep.get("Judge the plan")?.length ?? 0).toBe(1);

    // 5. Ledger heals -> recover() reconciles Plan for issue #2 and dispatches Judge the plan
    failWrites = false;
    await second.runner.recover();
    const judge2 = await harness.waitForStep(second.runs, s2.runId, "Judge the plan");
    expect(judge2.stepName).toBe("Judge the plan");
    expect(second.service.bridge.hasEvidencePending(s2.runId)).toBe(false);
  });

  it("R2: retrying an ended run returns already without displacing the active issue mapping", async () => {
    const harness = createHarness(home);
    await harness.seedLease(1);
    const { runs, bindings, runner } = harness.openService();
    closers.push(() => runs.close());
    await bindLiveOneIssue(home, runs, bindings);

    const oldStart = await runner.startIssueRun({
      issue: 1,
      request: "old",
      directory: home,
      runKey: "old",
    });
    if (oldStart.kind !== "started") throw new Error(oldStart.kind);
    await runner.stopIssueRun(1);
    await expect.poll(async () => (await runs.summarizeRun(oldStart.runId))?.state).toBe("ended");

    const newStart = await runner.startIssueRun({
      issue: 1,
      request: "new",
      directory: home,
      runKey: "new",
    });
    if (newStart.kind !== "started") throw new Error(newStart.kind);

    const retryOld = await runner.startIssueRun({
      issue: 1,
      request: "old",
      directory: home,
      runKey: "old",
    });
    expect(retryOld).toEqual({ kind: "already", runId: oldStart.runId });
    expect((await runner.runOfIssue(1))?.runId).toBe(newStart.runId);

    // stopIssueRun(1) continues targeting the active "new" run
    expect(await runner.stopIssueRun(1)).toEqual({ kind: "stopping" });
    await expect.poll(async () => (await runs.summarizeRun(newStart.runId))?.state).toBe("ended");
  });

  it("R3: interleaved owner resume + manual pause right before Factory resume keeps owner pause intact", async () => {
    let interleave = false;
    const harness = createHarness(home, {
      wrapService: (raw) => ({
        ...raw,
        runs: {
          ...raw.runs,
          async resumeRun(runId, by, condition) {
            if (interleave && by.kind === "service") {
              interleave = false;
              await raw.runs.resumeRun(runId, { kind: "owner" });
              await raw.runs.pauseRun(runId, { kind: "owner" });
            }
            return raw.runs.resumeRun(runId, by, condition);
          },
        },
      }),
    });
    await harness.seedLease(1);
    const { runs, bindings, runner, readRunRecord } = harness.openService();
    closers.push(() => runs.close());
    await bindLiveOneIssue(home, runs, bindings);

    const started = await runner.startIssueRun({ issue: 1, request: "r3", directory: home });
    if (started.kind !== "started") throw new Error(started.kind);

    await harness.state.mutate(PROJECT.projectId, (ledger) => {
      recordIssueJudgment({
        ledger,
        operationId: `hold-${ledger.escalations.length + 1}`,
        decision: { kind: "block", issue: 1, reason: "hold" },
        now: new Date(START_ISO),
        claimAttempt: null,
      });
    });
    await runner.syncHoldAndPause(1);
    expect((await runs.summarizeRun(started.runId))?.state).toBe("paused");

    await harness.state.mutate(PROJECT.projectId, (ledger) => {
      for (const esc of ledger.escalations) {
        if (esc.answeredAt === null && esc.blocksIssues.includes(1)) {
          esc.answer = resumeIssueChoice;
          esc.answeredAt = START_ISO;
        }
      }
    });
    interleave = true;
    await runner.syncHoldAndPause(1);

    const active = (await readRunRecord(started.runId)).moves.findLast(
      (m) => m.move === "paused" || m.move === "resumed",
    );
    expect(active?.move).toBe("paused");
    expect(active?.move === "paused" ? active.by.kind : null).toBe("owner");
  });

  it("R4: replays withheld recovery after hold clears under owner pause and ignores unrelated runs", async () => {
    const renewed: string[] = [];
    let checkCalls = 0;
    const harness = createHarness(home, {
      onAgentCheck: () => {
        checkCalls += 1;
      },
      onClaimRenew: (item) => {
        renewed.push(workItemKey(item));
      },
    });
    await harness.seedLease(1);

    const first = harness.openService();
    closers.push(() => first.runs.close());
    await bindLiveOneIssue(home, first.runs, first.bindings);

    const started = await first.runner.startIssueRun({ issue: 1, request: "r4", directory: home });
    if (started.kind !== "started") throw new Error(started.kind);
    await harness.waitForStep(first.runs, started.runId, "Plan");
    await first.runs.pauseRun(started.runId, { kind: "owner" });
    await harness.state.mutate(PROJECT.projectId, (ledger) => {
      recordIssueJudgment({
        ledger,
        operationId: `hold-${ledger.escalations.length + 1}`,
        decision: { kind: "block", issue: 1, reason: "hold" },
        now: new Date(START_ISO),
        claimAttempt: null,
      });
    });
    await startUnrelatedRunInHome(home, harness.claims);
    await first.runs.close();

    renewed.length = 0;
    checkCalls = 0;
    const second = harness.openService();
    closers.push(() => second.runs.close());
    await second.runner.recover();
    expect(checkCalls).toBe(0);
    expect(renewed.some((key) => key.includes("other/repo"))).toBe(false);

    // Clear Factory hold while owner pause remains active -> restores step monitoring without resuming owner pause
    await harness.state.mutate(PROJECT.projectId, (ledger) => {
      for (const esc of ledger.escalations) {
        if (esc.answeredAt === null && esc.blocksIssues.includes(1)) {
          esc.answer = resumeIssueChoice;
          esc.answeredAt = START_ISO;
        }
      }
    });
    await second.runner.syncHoldAndPause(1);
    expect((await second.runs.summarizeRun(started.runId))?.state).toBe("paused");
    expect(checkCalls).toBeGreaterThan(0);
    expect(await second.runs.resumeRun(started.runId, { kind: "owner" })).toEqual({ kind: "done" });
  });

  it("R5: re-verifies reservation token, lease, hold, and overlap at Clear to build settlement", async () => {
    const state = createLeanStateStore(home);
    await state.mutate(PROJECT.projectId, (ledger) => {
      ledger.leases[1] = leaseFor(1);
      ledger.leases[2] = leaseFor(2);
      ledger.leases[3] = leaseFor(3);
      ledger.leases[4] = leaseFor(4);
    });
    const plan = { revision: "rev-1", files: ["src/a.ts"], heavy: false, postedAt: START_ISO };

    const lostLease = createAtomicClearToBuild({
      projectId: PROJECT.projectId,
      here: HERE,
      state,
      now: () => new Date(START_ISO),
      readPolicy: async () => ({ sensitivePaths: [], recipeFiles: [] }),
      async afterGoWritten(issue) {
        await state.mutate(PROJECT.projectId, (ledger) => {
          if (ledger.leases[issue]) ledger.leases[issue].released = true;
        });
      },
    });
    expect(await lostLease({ issue: 1, plan, labels: [] })).toMatchObject({ kind: "failed" });
    expect(
      ((await state.read(PROJECT.projectId)) as GraphLiveLedger).graphLiveGoReservations?.[1],
    ).toBeUndefined();

    const replaced = createAtomicClearToBuild({
      projectId: PROJECT.projectId,
      here: HERE,
      state,
      now: () => new Date(START_ISO),
      readPolicy: async () => ({ sensitivePaths: [], recipeFiles: [] }),
      async afterGoWritten(issue) {
        await state.mutate(PROJECT.projectId, (raw) => {
          const ledger = raw as GraphLiveLedger;
          if (ledger.graphLiveGoReservations?.[issue]) {
            ledger.graphLiveGoReservations[issue] = {
              plan,
              status: "pending",
              at: START_ISO,
              token: "other-token",
            };
          }
        });
      },
    });
    expect(await replaced({ issue: 2, plan, labels: [] })).toMatchObject({ kind: "failed" });
    expect(
      ((await state.read(PROJECT.projectId)) as GraphLiveLedger).graphLiveGoReservations?.[2]
        ?.token,
    ).toBe("other-token");

    const heldDuring = createAtomicClearToBuild({
      projectId: PROJECT.projectId,
      here: HERE,
      state,
      now: () => new Date(START_ISO),
      readPolicy: async () => ({ sensitivePaths: [], recipeFiles: [] }),
      async afterGoWritten(issue) {
        await state.mutate(PROJECT.projectId, (ledger) => {
          recordIssueJudgment({
            ledger,
            operationId: "hold-r5",
            decision: { kind: "block", issue, reason: "hold" },
            now: new Date(START_ISO),
            claimAttempt: null,
          });
        });
      },
    });
    expect(await heldDuring({ issue: 3, plan, labels: [] })).toMatchObject({ kind: "waiting" });
    expect(
      ((await state.read(PROJECT.projectId)) as GraphLiveLedger).graphLiveGoReservations?.[3],
    ).toBeUndefined();

    let remoteOverlap: AdmissionFacts[] = [];
    const overlappedDuring = createAtomicClearToBuild({
      projectId: PROJECT.projectId,
      here: HERE,
      state,
      now: () => new Date(START_ISO),
      readPolicy: async () => ({ sensitivePaths: [], recipeFiles: [] }),
      readAdmissions: async () => remoteOverlap,
      async afterGoWritten() {
        remoteOverlap = [
          {
            number: 99,
            title: "Other",
            labels: [],
            trust: { trusted: true },
            heavy: false,
            priority: false,
            createdAt: START_ISO,
            plan: null,
            go: { at: START_ISO, files: ["src/a.ts"] },
            questions: [],
            sendBacks: [],
          },
        ];
      },
    });
    expect(await overlappedDuring({ issue: 4, plan, labels: [] })).toMatchObject({
      kind: "waiting",
    });
    expect(
      ((await state.read(PROJECT.projectId)) as GraphLiveLedger).graphLiveGoReservations?.[4],
    ).toBeUndefined();
  });

  it("R6: propagates Build stop(link: null) immediately to in-flight original start and repair without deadlocking", async () => {
    const state = createLeanStateStore(home);
    let releaseOrigStart: ((link: StepLink) => void) | null = null;
    let releaseRepair: (() => void) | null = null;
    const baseStopLinks: (StepLink | null)[] = [];
    const repairStopLinks: (StepLink | null)[] = [];
    const usable = new Set<string>(["worker-orig"]);

    const port = createBuildThreadReusePort({
      projectId: PROJECT.projectId,
      state,
      baseAgentDoer: {
        start: () =>
          new Promise<StepLink>((resolve) => {
            releaseOrigStart = resolve;
          }),
        stop: async (s) => {
          baseStopLinks.push(s.link);
          if (!s.link) releaseOrigStart?.({ kind: "thread", agentId: "worker-orig" });
        },
        check: async () => {},
      },
      isThreadUsable: async (id) => usable.has(id),
      deliverRepairBrief: () =>
        new Promise<void>((resolve) => {
          releaseRepair = resolve;
        }),
      stopRepairBrief: async ({ stop }) => {
        repairStopLinks.push(stop.link);
        if (!stop.link) releaseRepair?.();
      },
      now: () => new Date(START_ISO),
    });

    const run: RunStart = {
      format: 1,
      runId: "run-r6",
      startedAt: START_ISO,
      request: "r6",
      directory: home,
      fromCommit: null,
      startedBy: { kind: "service", service: "lean-factory" },
      inner: null,
      graph: { id: ONE_ISSUE_GRAPH.id, version: 1 },
      spendingLimitTokens: null,
      workItem: { kind: "issue", repository: PROJECT.repository, number: 7 },
    };
    const buildStep: StepToStart["step"] = {
      kind: "step",
      name: "Build",
      brief: "build",
      doer: { by: "agent-profile", profile: "p", otherAccountThan: null, oneAtATime: false },
      outcomes: [],
      again: [],
      gives: [],
      timeLimitMinutes: null,
    };
    const given = {
      lastResults: [],
      sidesWithout: [],
      againResult: null,
      values: {},
      outcomes: ["done"],
    };
    const t1 = { place: "1.0", try: 1, attempt: 1 };
    const t2 = { place: "1.0", try: 2, attempt: 2 };

    const p1 = port.start({ run, ticket: t1, step: buildStep, given });
    await expect.poll(() => Boolean(releaseOrigStart)).toBe(true);
    const race1 = await Promise.race([
      port.stop({ run, ticket: t1, step: buildStep, link: null, why: "stop" }).then(() => "ok"),
      new Promise<string>((resolve) => setTimeout(() => resolve("deadlock"), 300)),
    ]);
    expect(race1).toBe("ok");
    await p1;
    expect(baseStopLinks).toContain(null);
    expect(baseStopLinks).toContainEqual({ kind: "thread", agentId: "worker-orig" });

    const p2 = port.start({ run, ticket: t2, step: buildStep, given });
    await expect.poll(() => Boolean(releaseRepair)).toBe(true);
    const race2 = await Promise.race([
      port.stop({ run, ticket: t2, step: buildStep, link: null, why: "stop" }).then(() => "ok"),
      new Promise<string>((resolve) => setTimeout(() => resolve("deadlock"), 300)),
    ]);
    expect(race2).toBe("ok");
    await p2;
    expect(repairStopLinks).toContain(null);
    expect(repairStopLinks).toContainEqual({ kind: "thread", agentId: "worker-orig" });
  });

  it("R1a: preserves unresolved Review send-back evidence across an again boundary on restart", async () => {
    let failWrites = false;
    let skipMutateFailures = 0;
    const harness = createHarness(home, {
      shouldFailMutate: () => {
        if (!failWrites) return false;
        if (skipMutateFailures > 0) {
          skipMutateFailures -= 1;
          return false;
        }
        return true;
      },
    });
    await harness.seedLease(1);
    const first = harness.openService();
    closers.push(() => first.runs.close());
    await bindLiveOneIssue(home, first.runs, first.bindings);

    const started = await first.runner.startIssueRun({
      issue: 1,
      request: "r1a-sendback",
      directory: home,
    });
    if (started.kind !== "started") throw new Error(started.kind);

    const plan = await harness.waitForStep(first.runs, started.runId, "Plan");
    expect(
      await first.runner.finishIssueStep({
        issue: 1,
        stepName: "Plan",
        thread: plan.thread,
        finish: {
          step: null,
          outcome: "ready",
          summary: "plan",
          values: { files: ["src/app.ts"] },
          commit: null,
        },
      }),
    ).toEqual({ kind: "accepted" });

    const build1 = await harness.waitForStep(first.runs, started.runId, "Build");
    harness.setPull(1, HEAD_1);
    expect(
      await first.runner.finishIssueStep({
        issue: 1,
        stepName: "Build",
        thread: build1.thread,
        finish: { step: null, outcome: "done", summary: "built", values: {}, commit: HEAD_1 },
      }),
    ).toEqual({ kind: "accepted" });

    const review1 = await harness.waitForStep(first.runs, started.runId, "Review");
    failWrites = true;
    await expect(
      first.runner.finishIssueStep({
        issue: 1,
        stepName: "Review",
        thread: review1.thread,
        finish: {
          step: null,
          outcome: "changes needed",
          summary: "fix edge case",
          values: {},
          commit: HEAD_1,
        },
      }),
    ).rejects.toThrow("ledger write failed");

    // Wait until driver appends `again` while withholding Build try 2.
    await expect
      .poll(async () => hasAgainMove((await first.readRunRecord(started.runId)).moves))
      .toBe(true);
    expect(await isBuildTryOpen(first.runs, started.runId, 2)).toBe(false);

    // Restart while `graphLiveRuns` + `Plan` + `Build` mutates succeed and ONLY `Review` commit throws:
    // recovery must still replay `Review` across `again`, fail closed, and keep Build try 2 withheld!
    await first.runs.close();
    skipMutateFailures = 3; // 1: graphLiveRuns registration, 2: Plan replay, 3: Build replay; 4th (Review) throws!
    const second = harness.openService();
    closers.push(() => second.runs.close());
    await second.runner.recover();
    await new Promise((r) => setTimeout(r, 80));
    expect(second.service.bridge.hasEvidencePending(started.runId)).toBe(true);
    expect(await isBuildTryOpen(second.runs, started.runId, 2)).toBe(false);

    // Once ledger heals, recover() commits the Review send-back and allows Build try 2.
    failWrites = false;
    await second.runner.recover();
    expect(second.service.bridge.hasEvidencePending(started.runId)).toBe(false);
    await expect.poll(() => isBuildTryOpen(second.runs, started.runId, 2)).toBe(true);
    const after = (await harness.rawState.read(PROJECT.projectId)) as GraphLiveLedger;
    expect(after.localVerdicts?.[1]).toMatchObject({ sha: HEAD_1, approved: false });
  });

  it("R1b: driver-generated failed Plan start followed by owner redo reconciles cleanly on restart", async () => {
    let failFirstPlanStart = true;
    const answers: Promise<unknown>[] = [];
    const harness = createHarness(home, {
      onAgentStart: (start) => {
        if (start.step.name === "Plan" && failFirstPlanStart) {
          failFirstPlanStart = false;
          throw new Error("transient spawn failure");
        }
      },
      onAskYou: ({ answer }) => {
        answers.push(answer("redo"));
      },
    });
    await harness.seedLease(1);
    const first = harness.openService();
    closers.push(() => first.runs.close());
    await bindLiveOneIssue(home, first.runs, first.bindings);

    const started = await first.runner.startIssueRun({
      issue: 1,
      request: "r1b-redo",
      directory: home,
    });
    if (started.kind !== "started") throw new Error(started.kind);

    await expect.poll(() => answers.length).toBe(1);
    await Promise.all(answers);

    const planRedo = await harness.waitForStep(first.runs, started.runId, "Plan");
    expect(
      await first.runner.finishIssueStep({
        issue: 1,
        stepName: "Plan",
        thread: planRedo.thread,
        finish: {
          step: null,
          outcome: "needs judgment",
          summary: "plan after redo",
          values: { files: ["src/app.ts"] },
          commit: null,
        },
      }),
    ).toEqual({ kind: "accepted" });
    await harness.waitForStep(first.runs, started.runId, "Judge the plan");
    await first.runs.close();

    // Restart: earlier driver-generated `failed` Plan move has no linked thread and must NOT poison recovery.
    const second = harness.openService();
    closers.push(() => second.runs.close());
    await second.runner.recover();
    expect(second.service.bridge.hasEvidencePending(started.runId)).toBe(false);
  });

  it("R2b: concurrent recovery reading stale active old run cannot overwrite newer active mapping", async () => {
    let delayOldRead = false;
    let oldReadStarted: (() => void) | null = null;
    const oldReadEntered = new Promise<void>((resolve) => {
      oldReadStarted = resolve;
    });
    let releaseOldRead: (() => void) | null = null;
    const oldReadGate = new Promise<void>((resolve) => {
      releaseOldRead = resolve;
    });
    let oldRunId = "";

    const harness = createHarness(home, {
      wrapService: (raw) => ({
        ...raw,
        async readRunRecord(runId) {
          const snapshot = await raw.readRunRecord(runId);
          if (delayOldRead && runId === oldRunId) {
            delayOldRead = false;
            oldReadStarted?.();
            await oldReadGate;
          }
          return snapshot;
        },
      }),
    });
    await harness.seedLease(1);
    const { runs, bindings, runner } = harness.openService();
    closers.push(() => runs.close());
    await bindLiveOneIssue(home, runs, bindings);

    const oldStart = await runner.startIssueRun({
      issue: 1,
      request: "old",
      directory: home,
      runKey: "old",
    });
    if (oldStart.kind !== "started") throw new Error(oldStart.kind);
    oldRunId = oldStart.runId;

    // Start recovery; pause right after it reads an active snapshot of `old`.
    delayOldRead = true;
    const recoverPromise = runner.recover();
    await oldReadEntered;

    // While recovery is paused on stale `old`, `old` stops & ends, and `new` starts!
    expect(await runner.stopIssueRun(1)).toEqual({ kind: "stopping" });
    await expect.poll(async () => (await runs.summarizeRun(oldRunId))?.state).toBe("ended");

    const newStart = await runner.startIssueRun({
      issue: 1,
      request: "new",
      directory: home,
      runKey: "new",
    });
    if (newStart.kind !== "started") throw new Error(newStart.kind);
    expect((await runner.runOfIssue(1))?.runId).toBe(newStart.runId);

    // Release delayed recovery read -> MUST NOT displace `new` with ended `old`!
    releaseOldRead?.();
    await recoverPromise;
    expect((await runner.runOfIssue(1))?.runId).toBe(newStart.runId);
  });

  it("R4b: already resume followed by owner re-pause clears stale ownership and replays withheld recovery", async () => {
    let interleaveAlreadyAndRepause = false;
    let checkCalls = 0;
    const harness = createHarness(home, {
      onAgentCheck: () => {
        checkCalls += 1;
      },
      wrapService: (raw) => ({
        ...raw,
        runs: {
          ...raw.runs,
          async resumeRun(runId, by, condition) {
            if (interleaveAlreadyAndRepause && by.kind === "service") {
              interleaveAlreadyAndRepause = false;
              // Owner resumes BEFORE Factory's conditional resume -> Factory gets `already`!
              await raw.runs.resumeRun(runId, { kind: "owner" });
              const verdict = await raw.runs.resumeRun(runId, by, condition);
              expect(verdict).toEqual({ kind: "already" });
              // Owner manually pauses again BEFORE finishOwnedResume rereads the record!
              await raw.runs.pauseRun(runId, { kind: "owner" });
              return verdict;
            }
            return raw.runs.resumeRun(runId, by, condition);
          },
        },
      }),
    });
    await harness.seedLease(1);
    const first = harness.openService();
    closers.push(() => first.runs.close());
    await bindLiveOneIssue(home, first.runs, first.bindings);

    const started = await first.runner.startIssueRun({
      issue: 1,
      request: "r4b",
      directory: home,
    });
    if (started.kind !== "started") throw new Error(started.kind);
    await harness.waitForStep(first.runs, started.runId, "Plan");

    // Put issue on hold and let Factory pause it, then restart so recovery withholds monitoring.
    await harness.state.mutate(PROJECT.projectId, (ledger) => {
      recordIssueJudgment({
        ledger,
        operationId: "hold-r4b",
        decision: { kind: "block", issue: 1, reason: "hold" },
        now: new Date(START_ISO),
        claimAttempt: null,
      });
    });
    await first.runner.syncHoldAndPause(1);
    await first.runs.close();

    checkCalls = 0;
    const second = harness.openService();
    closers.push(() => second.runs.close());
    await second.runner.recover();
    expect(checkCalls).toBe(0);

    // Hold clears; owner resumes right before Factory's resumeRun (giving `already`) and immediately re-pauses.
    await harness.state.mutate(PROJECT.projectId, (ledger) => {
      for (const esc of ledger.escalations) {
        if (esc.answeredAt === null && esc.blocksIssues.includes(1)) {
          esc.answer = resumeIssueChoice;
          esc.answeredAt = START_ISO;
        }
      }
    });
    interleaveAlreadyAndRepause = true;
    await second.runner.syncHoldAndPause(1);

    // Owner manual pause must remain intact, stale Factory ownership cleared, and withheld recovery replayed!
    const active = (await second.readRunRecord(started.runId)).moves.findLast(
      (m) => m.move === "paused" || m.move === "resumed",
    );
    expect(active?.move).toBe("paused");
    expect(active?.move === "paused" ? active.by.kind : null).toBe("owner");
    expect((await second.runner.runOfIssue(1))?.factoryPauseMoveN).toBeNull();
    expect(checkCalls).toBeGreaterThan(0);
  });

  it("R5b: settlement and cleanup verify runtimeGo matches the pending reservation and preserve replacements", async () => {
    const state = createLeanStateStore(home);
    await state.mutate(PROJECT.projectId, (ledger) => {
      ledger.leases[1] = leaseFor(1);
      ledger.leases[2] = leaseFor(2);
      ledger.leases[3] = leaseFor(3);
    });
    const planA = { revision: "rev-a", files: ["src/a.ts"], heavy: false, postedAt: START_ISO };
    const planB = { revision: "rev-b", files: ["src/b.ts"], heavy: false, postedAt: START_ISO };

    // 1. runtimeGo deleted during afterGoWritten -> settlement refuses and clears stale reservation.
    const deletedGo = createAtomicClearToBuild({
      projectId: PROJECT.projectId,
      here: HERE,
      state,
      now: () => new Date(START_ISO),
      readPolicy: async () => ({ sensitivePaths: [], recipeFiles: [] }),
      async afterGoWritten(issue) {
        await state.mutate(PROJECT.projectId, (raw) => {
          const ledger = raw as GraphLiveLedger;
          if (ledger.runtimeGo) delete ledger.runtimeGo[issue];
        });
      },
    });
    expect(await deletedGo({ issue: 1, plan: planA, labels: [] })).toMatchObject({
      kind: "failed",
    });
    expect(
      ((await state.read(PROJECT.projectId)) as GraphLiveLedger).graphLiveGoReservations?.[1],
    ).toBeUndefined();

    // 2. runtimeGo replaced with plan B during afterGoWritten -> settlement refuses AND preserves plan B!
    const replacedGo = createAtomicClearToBuild({
      projectId: PROJECT.projectId,
      here: HERE,
      state,
      now: () => new Date(START_ISO),
      readPolicy: async () => ({ sensitivePaths: [], recipeFiles: [] }),
      async afterGoWritten(issue) {
        await state.mutate(PROJECT.projectId, (raw) => {
          const ledger = raw as GraphLiveLedger;
          (ledger.runtimeGo ??= {})[issue] = { plan: planB, at: "2026-12-26T00:01:00.000Z" };
        });
      },
    });
    expect(await replacedGo({ issue: 2, plan: planA, labels: [] })).toMatchObject({
      kind: "failed",
    });
    const ledger2 = (await state.read(PROJECT.projectId)) as GraphLiveLedger;
    expect(ledger2.graphLiveGoReservations?.[2]).toBeUndefined();
    expect(ledger2.runtimeGo?.[2]?.plan.revision).toBe("rev-b");

    // 3. Hold occurs AND runtimeGo replaced with plan B -> cleanup clears pending reservation WITHOUT wiping plan B!
    const heldWithReplacedGo = createAtomicClearToBuild({
      projectId: PROJECT.projectId,
      here: HERE,
      state,
      now: () => new Date(START_ISO),
      readPolicy: async () => ({ sensitivePaths: [], recipeFiles: [] }),
      async afterGoWritten(issue) {
        await state.mutate(PROJECT.projectId, (raw) => {
          const ledger = raw as GraphLiveLedger;
          (ledger.runtimeGo ??= {})[issue] = { plan: planB, at: "2026-12-26T00:02:00.000Z" };
          recordIssueJudgment({
            ledger,
            operationId: "hold-r5b",
            decision: { kind: "block", issue, reason: "hold" },
            now: new Date(START_ISO),
            claimAttempt: null,
          });
        });
      },
    });
    expect(await heldWithReplacedGo({ issue: 3, plan: planA, labels: [] })).toMatchObject({
      kind: "failed",
    });
    const ledger3 = (await state.read(PROJECT.projectId)) as GraphLiveLedger;
    expect(ledger3.graphLiveGoReservations?.[3]).toBeUndefined();
    expect(ledger3.runtimeGo?.[3]?.plan.revision).toBe("rev-b");
  });

  it("R6b: recovered pre-link stop (link: null) routes persisted repair ticket to stopRepairBrief and original to baseAgentDoer", async () => {
    const state = createLeanStateStore(home);
    const run: RunStart = {
      format: 1,
      runId: "run-r6b",
      startedAt: START_ISO,
      request: "r6b",
      directory: home,
      fromCommit: null,
      startedBy: { kind: "service", service: "lean-factory" },
      inner: null,
      graph: { id: ONE_ISSUE_GRAPH.id, version: 1 },
      spendingLimitTokens: null,
      workItem: { kind: "issue", repository: PROJECT.repository, number: 7 },
    };
    const buildStep: StepToStart["step"] = {
      kind: "step",
      name: "Build",
      brief: "build",
      doer: { by: "agent-profile", profile: "p", otherAccountThan: null, oneAtATime: false },
      outcomes: [],
      again: [],
      gives: [],
      timeLimitMinutes: null,
    };
    const origTicket = { place: "1.0", try: 1, attempt: 1 };
    const repairTicket = { place: "1.0", try: 2, attempt: 2 };

    // Simulate state left on disk after restart (empty in-memory inFlight map).
    await state.mutate(PROJECT.projectId, (raw) => {
      const ledger = raw as GraphLiveLedger;
      const record = {
        issue: 7,
        repository: PROJECT.repository,
        runId: run.runId,
        agentId: "worker-persisted",
        providerType: "codex",
        account: "acct-1",
        accountDefinition: "acct-1",
        openedAt: START_ISO,
        attempt: 1,
        tickets: {
          [stepKey(run.runId, origTicket)]: "original" as const,
          [stepKey(run.runId, repairTicket)]: "repair" as const,
        },
      };
      (ledger.graphLiveBuildThreadsByRun ??= {})[run.runId] = record;
      (ledger.graphLiveBuildThreads ??= {})[7] = structuredClone(record);
    });

    const baseStops: string[] = [];
    const repairStops: string[] = [];
    const recoveredPort = createBuildThreadReusePort({
      projectId: PROJECT.projectId,
      state,
      baseAgentDoer: {
        start: async () => ({ kind: "thread", agentId: "unused" }),
        stop: async (s) => {
          baseStops.push(`${s.ticket.try}:${s.link ? "linked" : "null"}`);
        },
        check: async () => {},
      },
      isThreadUsable: async () => true,
      deliverRepairBrief: async () => {},
      stopRepairBrief: async ({ agentId, stop }) => {
        repairStops.push(`${agentId}:${stop.ticket.try}:${stop.link ? "linked" : "null"}`);
      },
      now: () => new Date(START_ISO),
    });

    // Recovered pre-link stop on persisted repair ticket MUST call stopRepairBrief, NOT baseAgentDoer.stop!
    await recoveredPort.stop({
      run,
      ticket: repairTicket,
      step: buildStep,
      link: null,
      why: "stop",
    });
    expect(repairStops).toEqual(["worker-persisted:2:null"]);
    expect(baseStops).toEqual([]);

    // Recovered pre-link stop on persisted original ticket MUST still delegate to baseAgentDoer.stop!
    await recoveredPort.stop({ run, ticket: origTicket, step: buildStep, link: null, why: "stop" });
    expect(baseStops).toEqual(["1:null"]);
    expect(repairStops).toEqual(["worker-persisted:2:null"]);
  });

  it("R1c: concurrent recovery cannot clear a newer failed finish write using a stale snapshot", async () => {
    let failWrites = false;
    let skipOneMutateFailure = false;
    let delaySecondRead = false;
    let readCount = 0;
    let enteredDelayedRead: (() => void) | null = null;
    const delayedReadStarted = new Promise<void>((resolve) => {
      enteredDelayedRead = resolve;
    });
    let releaseDelayedRead: (() => void) | null = null;
    const delayedReadGate = new Promise<void>((resolve) => {
      releaseDelayedRead = resolve;
    });
    let targetRunId = "";

    const harness = createHarness(home, {
      shouldFailMutate: () => {
        if (!failWrites) return false;
        if (skipOneMutateFailure) {
          skipOneMutateFailure = false;
          return false;
        }
        return true;
      },
      wrapService: (raw) => ({
        ...raw,
        async readRunRecord(runId) {
          const snapshot = await raw.readRunRecord(runId);
          if (delaySecondRead && runId === targetRunId) {
            readCount += 1;
            // 1st read is initialSnapshot, 2nd read is inside inIssueStartTurn right before reconcile
            if (readCount === 2) {
              delaySecondRead = false;
              enteredDelayedRead?.();
              await delayedReadGate;
            }
          }
          return snapshot;
        },
      }),
    });
    await harness.seedLease(1);
    const { runs, bindings, runner, service } = harness.openService();
    closers.push(() => runs.close());
    await bindLiveOneIssue(home, runs, bindings);

    const started = await runner.startIssueRun({ issue: 1, request: "r1c", directory: home });
    if (started.kind !== "started") throw new Error(started.kind);
    targetRunId = started.runId;
    const plan = await harness.waitForStep(runs, started.runId, "Plan");

    // Start recovery while Plan is open and pause right after recovery took its snapshot.
    delaySecondRead = true;
    const recoverPromise = runner.recover();
    await delayedReadStarted;

    // While recovery holds its stale snapshot (Plan open), Plan finishes and its evidence write throws!
    failWrites = true;
    await expect(
      runner.finishIssueStep({
        issue: 1,
        stepName: "Plan",
        thread: plan.thread,
        finish: {
          step: null,
          outcome: "needs judgment",
          summary: "plan",
          values: { files: ["src/app.ts"] },
          commit: null,
        },
      }),
    ).rejects.toThrow("ledger write failed");
    expect(service.bridge.hasEvidencePending(started.runId)).toBe(true);

    // Let recoverSingleStart's graphLiveRuns lookup succeed while Plan evidence writes still fail:
    // recovery MUST re-read inside inFinishTurn, replay Plan (still failing), keep evidencePending set,
    // and NOT dispatch Judge the plan!
    skipOneMutateFailure = true;
    releaseDelayedRead?.();
    await recoverPromise;
    await new Promise((r) => setTimeout(r, 60));
    expect(service.bridge.hasEvidencePending(started.runId)).toBe(true);
    expect(harness.createdByStep.get("Judge the plan") ?? []).toEqual([]);

    // Once ledger heals, recover() commits Plan and dispatches Judge the plan.
    failWrites = false;
    await runner.recover();
    expect(service.bridge.hasEvidencePending(started.runId)).toBe(false);
    await harness.waitForStep(runs, started.runId, "Judge the plan");
  });

  it("R1d: failed Accept send-back write restores exact numbered improvements across restart", async () => {
    let failWrites = false;
    const harness = createHarness(home, { shouldFailMutate: () => failWrites });
    await harness.seedLease(1);
    const first = harness.openService();
    closers.push(() => first.runs.close());
    await bindLiveOneIssue(home, first.runs, first.bindings);

    const started = await first.runner.startIssueRun({ issue: 1, request: "r1d", directory: home });
    if (started.kind !== "started") throw new Error(started.kind);

    const plan = await harness.waitForStep(first.runs, started.runId, "Plan");
    expect(
      await first.runner.finishIssueStep({
        issue: 1,
        stepName: "Plan",
        thread: plan.thread,
        finish: {
          step: null,
          outcome: "ready",
          summary: "plan",
          values: { files: ["src/app.ts"] },
          commit: null,
        },
      }),
    ).toEqual({ kind: "accepted" });

    const build1 = await harness.waitForStep(first.runs, started.runId, "Build");
    harness.setPull(1, HEAD_1);
    expect(
      await first.runner.finishIssueStep({
        issue: 1,
        stepName: "Build",
        thread: build1.thread,
        finish: { step: null, outcome: "done", summary: "built", values: {}, commit: HEAD_1 },
      }),
    ).toEqual({ kind: "accepted" });

    const review1 = await harness.waitForStep(first.runs, started.runId, "Review");
    expect(
      await first.runner.finishIssueStep({
        issue: 1,
        stepName: "Review",
        thread: review1.thread,
        finish: { step: null, outcome: "approved", summary: "lgtm", values: {}, commit: HEAD_1 },
      }),
    ).toEqual({ kind: "accepted" });

    const accept1 = await harness.waitForStep(first.runs, started.runId, "Accept");
    const expectedImprovements = ["1. Handle empty payload cleanly", "2. Cover edge case in tests"];
    failWrites = true;
    await expect(
      first.runner.finishIssueStep({
        issue: 1,
        stepName: "Accept",
        thread: accept1.thread,
        finish: {
          step: null,
          outcome: "sent back",
          summary: "needs improvements",
          values: {},
          commit: HEAD_1,
        },
        improvements: expectedImprovements,
      }),
    ).rejects.toThrow("ledger write failed");

    await expect
      .poll(async () => hasAgainMove((await first.readRunRecord(started.runId)).moves))
      .toBe(true);
    await first.runs.close();

    // Restart after ledger heals -> replayed Accept send-back MUST restore the exact improvements list!
    failWrites = false;
    const second = harness.openService();
    closers.push(() => second.runs.close());
    await second.runner.recover();
    expect(second.service.bridge.hasEvidencePending(started.runId)).toBe(false);
    const ledger = (await harness.rawState.read(PROJECT.projectId)) as GraphLiveLedger;
    expect(ledger.acceptances[1]?.at(-1)?.improvements).toEqual(expectedImprovements);
  });

  it("R2c: transient read error on newer active mapping preserves mapping during recovery", async () => {
    let failReadOfNew = false;
    let newRunId = "";
    const harness = createHarness(home, {
      wrapService: (raw) => ({
        ...raw,
        async readRunRecord(runId) {
          if (failReadOfNew && runId === newRunId) {
            throw new Error("transient disk read error");
          }
          return raw.readRunRecord(runId);
        },
      }),
    });
    await harness.seedLease(1);
    const { runs, bindings, runner } = harness.openService();
    closers.push(() => runs.close());
    await bindLiveOneIssue(home, runs, bindings);

    // Start `old` (unended record on disk), clear in-memory claim so a newer active run `new` can be
    // started and mapped in `graphLiveRuns[1]` while `old`'s unended record remains on disk.
    const oldStart = await runner.startIssueRun({
      issue: 1,
      request: "old",
      directory: home,
      runKey: "old-r2c",
    });
    if (oldStart.kind !== "started") throw new Error(oldStart.kind);
    harness.held.clear();

    const newStart = await runner.startIssueRun({
      issue: 1,
      request: "new",
      directory: home,
      runKey: "new-r2c",
    });
    if (newStart.kind !== "started") throw new Error(newStart.kind);
    newRunId = newStart.runId;
    expect((await runner.runOfIssue(1))?.runId).toBe(newRunId);

    // During recovery, reading `new` fails transiently -> `old` MUST NOT displace `new`!
    failReadOfNew = true;
    await runner.recover();
    failReadOfNew = false;
    expect((await runner.runOfIssue(1))?.runId).toBe(newRunId);
  });

  it("R5c: live Build and Merge refuse missing reservation and same-revision/different-files divergence", async () => {
    const harness = createHarness(home);
    await harness.seedLease(1);
    const { runs, bindings, runner } = harness.openService();
    closers.push(() => runs.close());
    await bindLiveOneIssue(home, runs, bindings);

    const started = await runner.startIssueRun({ issue: 1, request: "r5c", directory: home });
    if (started.kind !== "started") throw new Error(started.kind);

    const plan = await harness.waitForStep(runs, started.runId, "Plan");
    expect(
      await runner.finishIssueStep({
        issue: 1,
        stepName: "Plan",
        thread: plan.thread,
        finish: {
          step: null,
          outcome: "ready",
          summary: "plan",
          values: { files: ["src/app.ts"] },
          commit: null,
        },
      }),
    ).toEqual({ kind: "accepted" });

    const build1 = await harness.waitForStep(runs, started.runId, "Build");
    harness.setPull(1, HEAD_1);

    // Save the committed reservation so we can test both missing reservation and file-list mismatch.
    const savedBefore = structuredClone(
      ((await harness.rawState.read(PROJECT.projectId)) as GraphLiveLedger)
        .graphLiveGoReservations?.[1],
    );
    expect(savedBefore?.status).toBe("committed");

    // 1. Missing reservation -> Build finish MUST be refused on live path!
    await harness.rawState.mutate(PROJECT.projectId, (raw) => {
      const ledger = raw as GraphLiveLedger;
      if (ledger.graphLiveGoReservations) delete ledger.graphLiveGoReservations[1];
    });
    expect(
      await runner.finishIssueStep({
        issue: 1,
        stepName: "Build",
        thread: build1.thread,
        finish: { step: null, outcome: "done", summary: "built", values: {}, commit: HEAD_1 },
      }),
    ).toMatchObject({ kind: "refused" });

    // 2. Same `at` and same `plan.revision`, but DIFFERENT `files` between reservation and runtimeGo -> refused!
    await harness.rawState.mutate(PROJECT.projectId, (raw) => {
      const ledger = raw as GraphLiveLedger;
      if (savedBefore) {
        (ledger.graphLiveGoReservations ??= {})[1] = {
          ...structuredClone(savedBefore),
          plan: { ...structuredClone(savedBefore.plan), files: ["src/other.ts"] },
        };
      }
    });
    expect(
      await runner.finishIssueStep({
        issue: 1,
        stepName: "Build",
        thread: build1.thread,
        finish: { step: null, outcome: "done", summary: "built", values: {}, commit: HEAD_1 },
      }),
    ).toMatchObject({ kind: "refused" });

    // Restore valid reservation -> Build succeeds; then test merge-evidence refusal on both mutations!
    await harness.rawState.mutate(PROJECT.projectId, (raw) => {
      const ledger = raw as GraphLiveLedger;
      if (savedBefore) (ledger.graphLiveGoReservations ??= {})[1] = structuredClone(savedBefore);
    });
    expect(
      await runner.finishIssueStep({
        issue: 1,
        stepName: "Build",
        thread: build1.thread,
        finish: { step: null, outcome: "done", summary: "built", values: {}, commit: HEAD_1 },
      }),
    ).toEqual({ kind: "accepted" });

    const validLedger = (await harness.rawState.read(PROJECT.projectId)) as GraphLiveLedger;
    const pull: PullFacts = {
      number: 71,
      head: HEAD_1,
      branch: "factory/issue-1",
      sameRepo: true,
      checks: "passing",
      reviewEligible: true,
      mergeable: true,
      trustedThreadsOpen: 0,
      labels: [],
      files: ["src/app.ts"],
      changes: [{ path: "src/app.ts", previousPath: null, status: "modified" }],
    };

    // Merge evidence with missing reservation -> unavailable!
    const missingResLedger = structuredClone(validLedger);
    delete missingResLedger.graphLiveGoReservations?.[1];
    expect(
      buildMergeEvidenceFromLedger({
        ledger: missingResLedger,
        issue: 1,
        here: HERE,
        pull,
        trust: { trusted: true },
        blocked: false,
        lease: missingResLedger.leases[1] ?? null,
        ownerOnly: { checkedHeadSha: HEAD_1, touched: [] },
        checksHeadSha: HEAD_1,
        trustedThreadsOpen: 0,
        sensitivePaths: [],
        changedTests: [],
      }),
    ).toMatchObject({ kind: "unavailable" });

    // Merge evidence with same revision & timestamp but different files -> unavailable!
    const diffFilesLedger = structuredClone(validLedger);
    if (diffFilesLedger.graphLiveGoReservations?.[1]) {
      diffFilesLedger.graphLiveGoReservations[1].plan.files = ["src/other.ts"];
    }
    expect(
      buildMergeEvidenceFromLedger({
        ledger: diffFilesLedger,
        issue: 1,
        here: HERE,
        pull,
        trust: { trusted: true },
        blocked: false,
        lease: diffFilesLedger.leases[1] ?? null,
        ownerOnly: { checkedHeadSha: HEAD_1, touched: [] },
        checksHeadSha: HEAD_1,
        trustedThreadsOpen: 0,
        sensitivePaths: [],
        changedTests: [],
      }),
    ).toMatchObject({ kind: "unavailable" });
  });

  it("R5d: Clear to build never clears an orphaned runtimeGo without establishing a reservation, and explicit plan pins must match it", async () => {
    const state = createLeanStateStore(home);
    const planA = { revision: "rev-a", files: ["src/a.ts"], heavy: false, postedAt: START_ISO };
    const planB = { revision: "rev-b", files: ["src/b.ts"], heavy: false, postedAt: START_ISO };
    await state.mutate(PROJECT.projectId, (raw) => {
      const ledger = raw as GraphLiveLedger;
      ledger.leases[1] = leaseFor(1);
      ledger.leases[2] = leaseFor(2);
      // Issue #1: orphaned runtimeGo with NO reservation and a missing sensitive-path plan approval.
      (ledger.runtimeGo ??= {})[1] = { plan: planA, at: START_ISO };
      // Issue #2: orphaned runtimeGo with NO reservation and valid preconditions.
      ledger.runtimeGo[2] = { plan: planB, at: START_ISO };
    });

    const clearToBuild = createAtomicClearToBuild({
      projectId: PROJECT.projectId,
      here: HERE,
      state,
      now: () => new Date(START_ISO),
      readPolicy: async () => ({ sensitivePaths: ["src/a.ts"], recipeFiles: [] }),
    });

    // 1a. Orphaned runtimeGo + unmet precondition -> MUST refuse (never clear without a committed reservation)!
    expect(await clearToBuild({ issue: 1, plan: planA, labels: [] })).toMatchObject({
      kind: "failed",
    });
    expect(
      ((await state.read(PROJECT.projectId)) as GraphLiveLedger).graphLiveGoReservations?.[1],
    ).toBeUndefined();

    // 1b. Orphaned runtimeGo + valid preconditions -> atomically establishes a committed reservation!
    expect(await clearToBuild({ issue: 2, plan: planB, labels: [] })).toBeNull();
    const after2 = (await state.read(PROJECT.projectId)) as GraphLiveLedger;
    expect(after2.graphLiveGoReservations?.[2]).toMatchObject({
      status: "committed",
      plan: planB,
    });

    // 2. Explicit planRevision on recordBuild & expectedPlanRevision on buildMergeEvidenceFromLedger
    //    MUST match the committed reservation (planB); pinning "rev-a" fails closed on both!
    const bridge = createFactoryEvidenceBridge({
      projectId: PROJECT.projectId,
      here: HERE,
      state,
      now: () => new Date(START_ISO),
    });
    expect(
      await bridge.recordBuild({
        issue: 2,
        runId: "run-r5d",
        headSha: HEAD_1,
        planRevision: "rev-a",
        runner: runnerRef("builder-r5d", "lead", "acct-builder"),
      }),
    ).toMatchObject({ ok: false });

    // Record valid Build for rev-b, then prove buildMergeEvidenceFromLedger refuses expectedPlanRevision: "rev-a".
    expect(
      await bridge.recordBuild({
        issue: 2,
        runId: "run-r5d",
        headSha: HEAD_1,
        planRevision: "rev-b",
        runner: runnerRef("builder-r5d", "lead", "acct-builder"),
      }),
    ).toEqual({ ok: true });

    const ledger2 = (await state.read(PROJECT.projectId)) as GraphLiveLedger;
    const pull2: PullFacts = {
      number: 72,
      head: HEAD_1,
      branch: "factory/issue-2",
      sameRepo: true,
      checks: "passing",
      reviewEligible: true,
      mergeable: true,
      trustedThreadsOpen: 0,
      labels: [],
      files: ["src/b.ts"],
      changes: [{ path: "src/b.ts", previousPath: null, status: "modified" }],
    };
    // Even if ledger Build/runtimeBuilderHead were tampered to rev-a while reservation is rev-b,
    // buildMergeEvidenceFromLedger with expectedPlanRevision: "rev-a" MUST still fail closed!
    const tamperedLedger = structuredClone(ledger2);
    if (tamperedLedger.graphLiveBuilds?.[2]) {
      tamperedLedger.graphLiveBuilds[2].planRevision = "rev-a";
    }
    if (tamperedLedger.runtimeBuilderHead?.[2]) {
      tamperedLedger.runtimeBuilderHead[2].planId = "rev-a";
    }
    expect(
      buildMergeEvidenceFromLedger({
        ledger: tamperedLedger,
        issue: 2,
        here: HERE,
        pull: pull2,
        trust: { trusted: true },
        blocked: false,
        lease: tamperedLedger.leases[2] ?? null,
        ownerOnly: { checkedHeadSha: HEAD_1, touched: [] },
        checksHeadSha: HEAD_1,
        trustedThreadsOpen: 0,
        sensitivePaths: [],
        changedTests: [],
        expectedPlanRevision: "rev-a",
      }),
    ).toMatchObject({
      kind: "unavailable",
      reason: expect.stringContaining("does not match the committed Clear to build reservation"),
    });

    // An explicitly supplied blank revision pin MUST also fail closed, never bypass verification!
    expect(
      buildMergeEvidenceFromLedger({
        ledger: tamperedLedger,
        issue: 2,
        here: HERE,
        pull: pull2,
        trust: { trusted: true },
        blocked: false,
        lease: tamperedLedger.leases[2] ?? null,
        ownerOnly: { checkedHeadSha: HEAD_1, touched: [] },
        checksHeadSha: HEAD_1,
        trustedThreadsOpen: 0,
        sensitivePaths: [],
        changedTests: [],
        expectedPlanRevision: "",
      }),
    ).toMatchObject({ kind: "unavailable" });
    expect(
      await bridge.recordBuild({
        issue: 2,
        runId: "run-r5d",
        headSha: HEAD_1,
        planRevision: "   ",
        runner: runnerRef("builder-r5d", "lead", "acct-builder"),
      }),
    ).toMatchObject({ ok: false });
  });
});
