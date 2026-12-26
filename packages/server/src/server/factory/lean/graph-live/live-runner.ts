import type { SavedGraph } from "@getpaseo/protocol/saved-graph";
import {
  GRAPH_RUN_LABEL,
  GRAPH_TICKET_LABEL,
  stepKey,
  ticketOfLabel,
} from "../../../runs/daemon/labels.js";
import { stepAt } from "../../../runs/engine/decide.js";
import type { StepToStart } from "../../../runs/engine/driver.js";
import type { OverlapCheck } from "../../../runs/locks/overlap.js";
import type { WorkClaims } from "../../../runs/locks/work-claims.js";
import type { WorkItem } from "../../../runs/locks/work-item.js";
import type { DoerName, DoerPort, RunQuestions } from "../../../runs/ports/router.js";
import type { Move, Ticket } from "../../../runs/record/moves.js";
import {
  createRunService,
  type RunFacts,
  type RunProblem,
  type RunReport,
  type RunService,
  type StartRunVerdict,
  type StepFinish,
  type StepFinishVerdict,
  type StepThread,
  type StopRunVerdict,
} from "../../../runs/service.js";
import { isOnHold } from "../issue-judgment.js";
import type { BoundProject, GraphBindings } from "../practice/binding.js";
import { FACTORY_ACTIONS, type FactoryAction } from "../practice/one-issue.js";
import type { Installation, LeanStateStore, RunnerRef } from "../types.js";
import { createBuildThreadReusePort, type BuildThreadReuseOptions } from "./build-thread.js";
import { createAtomicClearToBuild, type AtomicClearToBuildOptions } from "./clear-to-build-go.js";
import { createFactoryActions, type FactoryActionsOptions } from "./doer.js";
import {
  createFactoryEvidenceBridge,
  type EvidenceVerdict,
  type GraphLiveLedger,
  type LiveIssueRunRecord,
} from "./evidence-bridge.js";
import type { FactoryActionPorts } from "./ports.js";

/**
 * Live Factory runner bridge on top of `RunService`, `createHostWorkClaims`, and
 * `createFactoryActions`. Strictly gated behind verified `mode: "live"` qualification (20
 * consecutive distinct practice matches on the exact graph version) and NOT wired into
 * `bootstrap.ts` or `runs/daemon/open.ts` yet.
 */

const DEFAULT_SERVICE_NAME = "lean-factory";

export interface LiveFactoryGraphRunnerOptions {
  project: BoundProject;
  here: Installation;
  serviceName?: string;
  state: LeanStateStore;
  bindings: Pick<GraphBindings, "read">;
  runs: RunService;
  /** Whether the project's Factory is currently paused. */
  isProjectPaused(): Promise<boolean> | boolean;
  /** Reads a run's persisted record (for verifying `commitUnderReview` on step finishes). */
  readRunRecord?: (runId: string) => Promise<{ moves: Move[]; graph: SavedGraph }>;
  now(): Date;
}

export interface StartLiveIssueRunInput {
  issue: number;
  request: string;
  directory: string;
  allowedRootDirectory?: string;
  questionAgentId?: string;
  runKey?: string;
  expectedFiles?: string[];
}

export interface FinishLiveIssueStepInput {
  issue: number;
  stepName:
    | "Plan"
    | "Judge the plan"
    | "Build"
    | "Review"
    | "Security review"
    | "Test-change review"
    | "Accept";
  thread: StepThread;
  runner: RunnerRef;
  finish: StepFinish;
  /** Explicit reviewed head SHA when `readRunRecord` is not supplied. */
  expectedHead?: string;
  /** Required for `Security review`. */
  sensitivePaths?: readonly string[];
  /** Required for `Test-change review`. */
  changedTests?: readonly string[];
  /** Optional numbered improvements when `Accept` sends back. */
  improvements?: readonly string[];
}

function actionOf(step: StepToStart["step"] | null): FactoryAction | null {
  if (step?.doer.by !== "command" || step.doer.command.kind !== "action") return null;
  const { action } = step.doer.command;
  return FACTORY_ACTIONS.find((known) => known === action) ?? null;
}

function commitUnderReviewOf(graph: SavedGraph, moves: readonly Move[]): string | null {
  const passed = moves.findLast(
    (move): move is Extract<Move, { move: "finished" }> =>
      move.move === "finished" &&
      move.outcome === "passed" &&
      actionOf(stepAt(graph, move.ticket.place)) === "factory-checks-before-review",
  );
  return passed?.result.commit ?? null;
}

function actionValuesAtHead(
  graph: SavedGraph,
  moves: readonly Move[],
  action: FactoryAction,
  headSha: string,
  key: string,
): string[] | null {
  const found = moves.findLast(
    (move): move is Extract<Move, { move: "finished" }> =>
      move.move === "finished" &&
      move.result.commit === headSha &&
      actionOf(stepAt(graph, move.ticket.place)) === action,
  );
  return found ? stringListValue(found.result.values, key) : null;
}

function sameTicket(left: Ticket, right: Ticket): boolean {
  return left.place === right.place && left.try === right.try && left.attempt === right.attempt;
}

function stringListValue(values: StepFinish["values"], key: string): string[] {
  if (!Object.hasOwn(values, key)) return [];
  const raw = values[key];
  return Array.isArray(raw) ? raw : [raw];
}

function acceptanceOutcomeOf(outcome: string): "accepted" | "escalated" | "sent-back" {
  if (outcome === "accepted") return "accepted";
  return outcome === "sent back too often" ? "escalated" : "sent-back";
}

function matchesOpenTicket(
  runId: string,
  ticket: Ticket,
  thread: StepThread,
  stepArg: string | null,
): boolean {
  if (stepArg !== null && stepArg !== stepKey(runId, ticket)) return false;
  if (thread.labels[GRAPH_RUN_LABEL] !== runId) return false;
  const labelTicket = ticketOfLabel(thread.labels[GRAPH_TICKET_LABEL] ?? "");
  return labelTicket !== null && sameTicket(labelTicket, ticket);
}

export function createLiveFactoryGraphRunner({
  project,
  here,
  serviceName = DEFAULT_SERVICE_NAME,
  state,
  bindings,
  runs,
  isProjectPaused,
  readRunRecord,
  now,
}: LiveFactoryGraphRunnerOptions) {
  const { projectId, repository } = project;
  const evidence = createFactoryEvidenceBridge({ projectId, here, state, now });
  const serviceActor = { kind: "service" as const, service: serviceName };

  async function runOfIssue(issue: number): Promise<LiveIssueRunRecord | null> {
    const ledger = (await state.read(projectId)) as GraphLiveLedger;
    return ledger.graphLiveRuns?.[issue] ?? null;
  }

  async function resolveReviewContext(
    runId: string,
    explicitHead: string | undefined,
  ): Promise<{ head: string; record: { moves: Move[]; graph: SavedGraph } | null }> {
    const record = readRunRecord ? await readRunRecord(runId) : null;
    const fromRecord = record ? commitUnderReviewOf(record.graph, record.moves) : null;
    return { head: fromRecord ?? explicitHead ?? "", record };
  }

  async function recordReviewedStep(
    runId: string,
    input: FinishLiveIssueStepInput & {
      stepName: "Review" | "Security review" | "Test-change review" | "Accept";
    },
  ): Promise<EvidenceVerdict> {
    const { issue, stepName, runner, finish } = input;
    const { head: expectedHead, record } = await resolveReviewContext(runId, input.expectedHead);
    if (stepName === "Review") {
      return evidence.recordReview({
        issue,
        expectedHead,
        reportedCommit: finish.commit,
        approved: finish.outcome === "approved",
        findings: finish.summary,
        runner,
      });
    }
    if (stepName === "Security review") {
      const fromRecord = record
        ? actionValuesAtHead(
            record.graph,
            record.moves,
            "factory-sensitive-files",
            expectedHead,
            "sensitive_files",
          )
        : null;
      return evidence.recordSecurityReview({
        issue,
        expectedHead,
        reportedCommit: finish.commit,
        approved: finish.outcome === "approved",
        sensitivePaths: input.sensitivePaths ?? fromRecord ?? [],
        findings: finish.summary,
        runner,
      });
    }
    if (stepName === "Test-change review") {
      const fromRecord = record
        ? actionValuesAtHead(
            record.graph,
            record.moves,
            "factory-existing-tests",
            expectedHead,
            "changed_tests",
          )
        : null;
      return evidence.recordTestChangeReview({
        issue,
        expectedHead,
        reportedCommit: finish.commit,
        approved: finish.outcome === "approved",
        changedTests: input.changedTests ?? fromRecord ?? [],
        findings: finish.summary,
        runner,
      });
    }
    return evidence.recordAcceptance({
      issue,
      expectedHead,
      reportedCommit: finish.commit,
      outcome: acceptanceOutcomeOf(finish.outcome),
      improvements: input.improvements,
      runner,
    });
  }

  async function recordEvidenceForStep(
    runId: string,
    input: FinishLiveIssueStepInput,
  ): Promise<EvidenceVerdict> {
    const { issue, stepName, runner, finish } = input;
    if (finish.outcome === "out of date") return { ok: true };
    if (stepName === "Plan") {
      return evidence.recordPlan({
        issue,
        files: stringListValue(finish.values, "files"),
        runner,
      });
    }
    if (stepName === "Judge the plan") {
      return evidence.recordPlanApproval({ issue, approved: finish.outcome === "go" });
    }
    if (stepName === "Build") {
      return evidence.recordBuild({
        issue,
        runId,
        headSha: finish.commit ?? "",
        runner,
      });
    }
    return recordReviewedStep(runId, { ...input, stepName });
  }

  async function syncOneRun(
    record: LiveIssueRunRecord,
    projectPaused: boolean,
    ledger: GraphLiveLedger,
  ): Promise<void> {
    const summary = await runs.summarizeRun(record.runId);
    if (
      !summary ||
      summary.state === "ended" ||
      summary.state === "stopping" ||
      summary.state === "damaged"
    ) {
      return;
    }
    const shouldPause = projectPaused || isOnHold(ledger, record.issue, now());
    if (shouldPause) {
      if (summary.state === "paused") return;
      const verdict = await runs.pauseRun(record.runId, serviceActor);
      if (verdict.kind === "done") {
        await state.mutate(projectId, (raw) => {
          const current = (raw as GraphLiveLedger).graphLiveRuns?.[record.issue];
          if (current?.runId === record.runId) current.pausedByFactory = true;
        });
      }
      return;
    }
    if (!record.pausedByFactory) return;
    if (summary.state === "paused") {
      await runs.resumeRun(record.runId, serviceActor);
    }
    await state.mutate(projectId, (raw) => {
      const current = (raw as GraphLiveLedger).graphLiveRuns?.[record.issue];
      if (current?.runId === record.runId) current.pausedByFactory = false;
    });
  }

  return {
    evidence,
    runOfIssue,

    async startIssueRun(input: StartLiveIssueRunInput): Promise<StartRunVerdict> {
      const qualified = await bindings.read(project);
      if (qualified.kind !== "live") {
        if (qualified.kind === "refused") return { kind: "refused", reason: qualified.reason };
        const reason =
          qualified.kind === "practice"
            ? "Project is in practice mode and has not been switched to qualified live mode."
            : "No qualified live graph is bound for this project.";
        return { kind: "refused", reason };
      }
      if (await isProjectPaused()) {
        return { kind: "refused", reason: "Factory is paused for this project." };
      }
      const ledger = (await state.read(projectId)) as GraphLiveLedger;
      if (isOnHold(ledger, input.issue, now())) {
        return {
          kind: "refused",
          reason: `Issue #${input.issue} is on hold in Factory.`,
        };
      }
      const { graph, setAt } = qualified.binding;
      const verdict = await runs.startServiceRun({
        service: serviceName,
        graphId: graph.id,
        graphVersion: graph.version,
        request: input.request,
        runKey: input.runKey ?? `issue-${input.issue}-${setAt}`,
        directory: input.directory,
        ...(input.allowedRootDirectory !== undefined
          ? { allowedRootDirectory: input.allowedRootDirectory }
          : {}),
        ...(input.questionAgentId ? { questionAgentId: input.questionAgentId } : {}),
        runsCommandsFreely: true,
        allowBuiltInActions: true,
        workItem: { kind: "issue", repository, number: input.issue },
        ...(input.expectedFiles ? { expectedFiles: input.expectedFiles } : {}),
      });
      if (verdict.kind === "started" || verdict.kind === "already") {
        await state.mutate(projectId, (raw) => {
          const liveLedger = raw as GraphLiveLedger;
          const existing = liveLedger.graphLiveRuns?.[input.issue];
          if (existing?.runId === verdict.runId) return;
          (liveLedger.graphLiveRuns ??= {})[input.issue] = {
            issue: input.issue,
            runId: verdict.runId,
            graph,
            startedAt: now().toISOString(),
            pausedByFactory: false,
          };
        });
      }
      return verdict;
    },

    async finishIssueStep(input: FinishLiveIssueStepInput): Promise<StepFinishVerdict> {
      const tracked = await runOfIssue(input.issue);
      if (!tracked) {
        return {
          kind: "refused",
          reason: `No live graph run is tracked for issue #${input.issue}.`,
        };
      }
      if (input.thread.agentId !== input.runner.agentId) {
        return { kind: "refused", reason: "Step thread and runner identity do not match." };
      }
      const view = await runs.viewRun(tracked.runId, input.thread);
      const openStep = view?.atWork.find(
        (item) =>
          item.step === input.stepName &&
          item.link?.kind === "thread" &&
          item.link.agentId === input.thread.agentId,
      );
      if (!openStep) {
        return runs.finishStep(input.thread, input.finish);
      }
      if (!matchesOpenTicket(tracked.runId, openStep.ticket, input.thread, input.finish.step)) {
        return runs.finishStep(input.thread, input.finish);
      }
      const recorded = await recordEvidenceForStep(tracked.runId, input);
      if (!recorded.ok) {
        return { kind: "refused", reason: recorded.reason };
      }
      return runs.finishStep(input.thread, input.finish);
    },

    async syncHoldAndPause(issue?: number): Promise<void> {
      const [projectPaused, rawLedger] = await Promise.all([
        isProjectPaused(),
        state.read(projectId),
      ]);
      const ledger = rawLedger as GraphLiveLedger;
      const entries = Object.values(ledger.graphLiveRuns ?? {}).filter(
        (entry) => issue === undefined || entry.issue === issue,
      );
      for (const entry of entries) {
        await syncOneRun(entry, projectPaused, ledger);
      }
    },

    async stopIssueRun(issue: number): Promise<StopRunVerdict> {
      const tracked = await runOfIssue(issue);
      if (!tracked) {
        return { kind: "refused", reason: `No live graph run is tracked for issue #${issue}.` };
      }
      return runs.stopRun(tracked.runId, serviceActor);
    },
  };
}
export type LiveFactoryGraphRunner = ReturnType<typeof createLiveFactoryGraphRunner>;

export interface LiveFactoryRunServiceOptions {
  home: string;
  project: BoundProject;
  here: Installation;
  state: LeanStateStore;
  now(): Date;
  elapsedMs?: () => number;
  claimsFor: (item: WorkItem) => WorkClaims | null;
  isLeanOn: (repository: string) => Promise<boolean> | boolean;
  overlap?: OverlapCheck;
  actionPorts: FactoryActionPorts;
  clearToBuildGo?: Omit<
    AtomicClearToBuildOptions,
    "projectId" | "here" | "state" | "now" | "readPolicy"
  >;
  buildThreadReuse: Omit<BuildThreadReuseOptions, "projectId" | "state" | "baseAgentDoer" | "now">;
  outside(
    report: RunReport,
    facts: RunFacts,
  ): {
    doers: Record<DoerName, DoerPort>;
    questions: RunQuestions;
    hasBegun(runId: string, ticket: Ticket, step: StepToStart["step"]): Promise<boolean>;
    noticeBriefs(agentId: string): Promise<void>;
    close(): Promise<void>;
  };
  onProblem(problem: RunProblem): void;
  actionSchedule?: FactoryActionsOptions["schedule"];
}

/**
 * Composes `createRunService` with `createHostWorkClaims` (`lean-guard`), atomic
 * `Clear to build` go-writes, `createFactoryActions`, and same-thread Build repair reuse.
 * Kept strictly inside `factory/lean/graph-live/` and never called by `bootstrap.ts` or
 * `runs/daemon/open.ts`.
 */
export function createLiveFactoryRunService(options: LiveFactoryRunServiceOptions): {
  runs: RunService;
  readRunRecord(runId: string): Promise<{ moves: Move[]; graph: SavedGraph }>;
} {
  let factsRef: RunFacts | null = null;
  const commitClearToBuildGo = createAtomicClearToBuild({
    projectId: options.project.projectId,
    here: options.here,
    state: options.state,
    now: options.now,
    readPolicy: options.actionPorts.readPolicy,
    ...options.clearToBuildGo,
  });
  const ports: FactoryActionPorts = {
    ...options.actionPorts,
    commitClearToBuildGo: options.actionPorts.commitClearToBuildGo ?? commitClearToBuildGo,
  };

  const runs = createRunService({
    home: options.home,
    now: options.now,
    elapsedMs: options.elapsedMs,
    actions: new Set(FACTORY_ACTIONS),
    claimsFor: options.claimsFor,
    isLeanOn: options.isLeanOn,
    overlap: options.overlap,
    onProblem: options.onProblem,
    outside(report, _stepDirectory, facts) {
      factsRef = facts;
      const base = options.outside(report, facts);
      const agentWithReuse = createBuildThreadReusePort({
        projectId: options.project.projectId,
        state: options.state,
        baseAgentDoer: base.doers.agent,
        now: options.now,
        ...options.buildThreadReuse,
      });
      const actions = createFactoryActions({
        ports,
        repository: options.project.repository,
        store: { read: facts.readRunRecord },
        loadGraph: facts.loadGraph,
        report,
        now: () => options.now().getTime(),
        schedule: options.actionSchedule,
        onProblem: (runId, error) => options.onProblem({ kind: "run-failed", runId, error }),
        async limitEnd(input) {
          if (input.step.timeLimitMinutes === null) return Infinity;
          const record = await facts.readRunRecord(input.run.runId);
          const began = record.moves.find(
            (move) => move.move === "about-to-start" && sameTicket(move.ticket, input.ticket),
          );
          const since = began ? Date.parse(began.at) : options.now().getTime();
          return facts.limitEnd(input.run.runId, since, input.step.timeLimitMinutes * 60_000);
        },
      });
      return {
        doers: { ...base.doers, agent: agentWithReuse },
        action: actions,
        questions: base.questions,
        hasBegun: base.hasBegun,
        noticeBriefs: base.noticeBriefs,
        async close() {
          await Promise.all([actions.close(), base.close()]);
        },
      };
    },
  });

  return {
    runs,
    async readRunRecord(runId: string) {
      if (!factsRef) throw new Error("Run service is not initialized.");
      const record = await factsRef.readRunRecord(runId);
      const graph = await factsRef.loadGraph(record.start.graph.id, record.start.graph.version);
      return { moves: record.moves, graph };
    },
  };
}
