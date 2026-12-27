import { createHash } from "node:crypto";
import type { SavedGraph } from "@getpaseo/protocol/saved-graph";
import {
  GRAPH_RUN_LABEL,
  GRAPH_TICKET_LABEL,
  stepKey,
  ticketOfLabel,
} from "../../../runs/daemon/labels.js";
import { decide, judgeFinish, stepAt } from "../../../runs/engine/decide.js";
import type { StepToStart } from "../../../runs/engine/driver.js";
import type { OverlapCheck } from "../../../runs/locks/overlap.js";
import type { WorkClaims } from "../../../runs/locks/work-claims.js";
import type { WorkItem } from "../../../runs/locks/work-item.js";
import type { DoerName, DoerPort, RunQuestions } from "../../../runs/ports/router.js";
import {
  starterServiceOf,
  threadOfLink,
  type Move,
  type RunStart,
  type StepLink,
  type Ticket,
} from "../../../runs/record/moves.js";
import type { RunRecordStore } from "../../../runs/record/store.js";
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
import type { Installation, LeanStateStore, RunnerRef, RunnerRole } from "../types.js";
import { createBuildThreadReusePort, type BuildThreadReuseOptions } from "./build-thread.js";
import { createAtomicClearToBuild, type AtomicClearToBuildOptions } from "./clear-to-build-go.js";
import { createFactoryActions, type FactoryActionsOptions } from "./doer.js";
import {
  createFactoryEvidenceBridge,
  deterministicPlanRevision,
  type EvidenceVerdict,
  type GraphLiveLedger,
  type LiveIssueRunRecord,
} from "./evidence-bridge.js";
import type { FactoryActionPorts } from "./ports.js";

/**
 * Live Factory runner bridge on top of `RunService`, `createHostWorkClaims`, and
 * `createFactoryActions`. Strictly gated behind verified `mode: "live"` qualification (20
 * consecutive distinct practice matches from a fresh replay on the exact graph version) and NOT
 * wired into `bootstrap.ts` or `runs/daemon/open.ts` yet.
 */

const DEFAULT_SERVICE_NAME = "lean-factory";
const FULL_COMMIT = /^[0-9a-f]{40}$/u;

export type LiveAgentStepName =
  | "Plan"
  | "Judge the plan"
  | "Build"
  | "Review"
  | "Security review"
  | "Test-change review"
  | "Accept";

export interface LiveRunRecordSnapshot {
  start: RunStart;
  moves: Move[];
  graph: SavedGraph;
}

export interface LiveFactoryRunBridgeControls {
  authorizeRun(runId: string): void;
  revokeRun(runId: string): void;
  clearAuthorizedRuns(): void;
  withPendingStart<T>(
    issue: number,
    graph: { id: string; version: number },
    work: () => Promise<T>,
  ): Promise<T>;
  inEvidenceCommit<T>(runId: string, work: () => Promise<T>): Promise<T>;
  recoverAuthorized(): Promise<void>;
}

export interface LiveFactoryRunServiceHandle {
  /** RunService operations excluding raw `recover()`; recovery MUST go through `runner.recover()`. */
  runs: Omit<RunService, "recover">;
  readRunRecord(runId: string): Promise<LiveRunRecordSnapshot>;
  listRunStarts: RunRecordStore["listStarts"];
  bridge: LiveFactoryRunBridgeControls;
}

export interface LiveFactoryGraphRunnerOptions {
  project: BoundProject;
  here: Installation;
  serviceName?: string;
  state: LeanStateStore;
  bindings: Pick<GraphBindings, "read">;
  service: LiveFactoryRunServiceHandle;
  /** Whether the project's Factory is currently paused. */
  isProjectPaused(): Promise<boolean> | boolean;
  /**
   * Resolves a trusted `RunnerRef` from authoritative daemon/thread records. Never fabricated from
   * untrusted step finish inputs.
   */
  resolveRunner(input: {
    agentId: string;
    role: RunnerRole;
    issue: number;
    runId: string;
  }): Promise<RunnerRef | null>;
  now(): Date;
}

export interface StartLiveIssueRunInput {
  issue: number;
  request: string;
  directory: string;
  allowedRootDirectory?: string;
  questionAgentId?: string;
  /** Optional suffix namespaced inside `(projectId, repository, issue, graphId, version, setAt)`. */
  runKey?: string;
  expectedFiles?: string[];
}

export interface FinishLiveIssueStepInput {
  issue: number;
  stepName: LiveAgentStepName;
  thread: StepThread;
  finish: StepFinish;
  /** Optional numbered improvements when `Accept` sends back. */
  improvements?: readonly string[];
}

type FinishedMove = Extract<Move, { move: "finished" }>;
type PausedMove = Extract<Move, { move: "paused" }>;

const STEP_ROLES: Partial<Record<LiveAgentStepName, RunnerRole>> = {
  Build: "lead",
  Review: "reviewer",
  "Security review": "reviewer",
  "Test-change review": "reviewer",
  Accept: "foreman-op",
};

function actionOf(step: StepToStart["step"] | null): FactoryAction | null {
  if (step?.doer.by !== "command" || step.doer.command.kind !== "action") return null;
  const { action } = step.doer.command;
  return FACTORY_ACTIONS.find((known) => known === action) ?? null;
}

function sameTicket(left: Ticket, right: Ticket): boolean {
  return left.place === right.place && left.try === right.try && left.attempt === right.attempt;
}

function linkOf(moves: readonly Move[], ticket: Ticket): StepLink | null {
  for (const move of moves) {
    if (move.move === "started" && sameTicket(move.ticket, ticket)) return move.link;
  }
  return null;
}

function finishedOf(moves: readonly Move[], ticket: Ticket): FinishedMove | null {
  for (const move of moves) {
    if (move.move === "finished" && sameTicket(move.ticket, ticket)) return move;
  }
  return null;
}

function activePauseMove(moves: readonly Move[]): PausedMove | null {
  const last = moves.findLast((move) => move.move === "paused" || move.move === "resumed");
  return last?.move === "paused" ? last : null;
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

function scopedRunKey(input: {
  projectId: string;
  repository: string;
  issue: number;
  graph: { id: string; version: number };
  setAt: string;
  suffix?: string;
}): string {
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        input.projectId,
        input.repository.toLowerCase(),
        input.issue,
        input.graph.id,
        input.graph.version,
        input.setAt,
        input.suffix?.trim() ?? "",
      ]),
    )
    .digest("hex");
  return `factory-live:${digest.slice(0, 32)}`;
}

function verifyExistingStartMatches(
  start: RunStart,
  expected: {
    serviceName: string;
    repository: string;
    issue: number;
    graph: { id: string; version: number };
  },
): string | null {
  if (starterServiceOf(start) !== expected.serviceName) {
    return "Existing run is not owned by this Factory service.";
  }
  if (
    start.workItem?.kind !== "issue" ||
    start.workItem.number !== expected.issue ||
    start.workItem.repository.toLowerCase() !== expected.repository.toLowerCase()
  ) {
    return "Existing run belongs to a different repository or issue.";
  }
  if (start.graph.id !== expected.graph.id || start.graph.version !== expected.graph.version) {
    return "Existing run uses a different graph or version.";
  }
  return null;
}

function latestAgainBefore(moves: readonly Move[], beforeN: number): number {
  let latest = 0;
  for (const move of moves) {
    if (move.n >= beforeN) break;
    if (move.move === "again") latest = move.n;
  }
  return latest;
}

function checksMoveForTry(
  graph: SavedGraph,
  moves: readonly Move[],
  tryNumber: number,
  beforeN: number,
): FinishedMove | null {
  const afterN = latestAgainBefore(moves, beforeN);
  return (
    moves.findLast(
      (move): move is FinishedMove =>
        move.n > afterN &&
        move.n < beforeN &&
        move.move === "finished" &&
        move.outcome === "passed" &&
        move.ticket.try === tryNumber &&
        actionOf(stepAt(graph, move.ticket.place)) === "factory-checks-before-review",
    ) ?? null
  );
}

function verifiedActionList(
  graph: SavedGraph,
  moves: readonly Move[],
  options: {
    action: FactoryAction;
    expectedOutcome: string;
    headSha: string;
    tryNumber: number;
    afterN: number;
    beforeN: number;
    key: string;
  },
): string[] | null {
  const found = moves.findLast(
    (move): move is FinishedMove =>
      move.n > options.afterN &&
      move.n < options.beforeN &&
      move.move === "finished" &&
      move.outcome === options.expectedOutcome &&
      move.ticket.try === options.tryNumber &&
      move.result.commit === options.headSha &&
      actionOf(stepAt(graph, move.ticket.place)) === options.action,
  );
  return found ? stringListValue(found.result.values, options.key) : null;
}

function isLiveAgentStep(name: string | undefined): name is LiveAgentStepName {
  return (
    name === "Plan" ||
    name === "Judge the plan" ||
    name === "Build" ||
    name === "Review" ||
    name === "Security review" ||
    name === "Test-change review" ||
    name === "Accept"
  );
}

interface PreparedStepEvidence {
  stepName: LiveAgentStepName;
  issue: number;
  runId: string;
  ticket: Ticket;
  outcome: string;
  summary: string;
  values: StepFinish["values"];
  commit: string | null;
  runner: RunnerRef | null;
  expectedHead: string | null;
  planRevision: string | null;
  sensitivePaths: string[] | null;
  changedTests: string[] | null;
  improvements?: readonly string[];
}

function createTurnSerializer() {
  const turns = new Map<string, Promise<void>>();
  return function inTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = turns.get(key) ?? Promise.resolve();
    const result = previous.then(work);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    turns.set(key, tail);
    void tail.then(() => {
      if (turns.get(key) === tail) turns.delete(key);
      return undefined;
    });
    return result;
  };
}

export function createLiveFactoryGraphRunner({
  project,
  here,
  serviceName = DEFAULT_SERVICE_NAME,
  state,
  bindings,
  service,
  isProjectPaused,
  resolveRunner,
  now,
}: LiveFactoryGraphRunnerOptions) {
  const { projectId, repository } = project;
  const { runs, readRunRecord, listRunStarts, bridge } = service;
  const evidence = createFactoryEvidenceBridge({ projectId, here, state, now });
  const serviceActor = { kind: "service" as const, service: serviceName };
  const inFinishTurn = createTurnSerializer();
  const inPauseTurn = createTurnSerializer();
  const withheldAtRecovery = new Set<string>();

  async function runOfIssue(issue: number): Promise<LiveIssueRunRecord | null> {
    const ledger = (await state.read(projectId)) as GraphLiveLedger;
    return ledger.graphLiveRuns?.[issue] ?? null;
  }

  async function resolveTrustedRunner(
    stepName: LiveAgentStepName,
    agentId: string,
    issue: number,
    runId: string,
  ): Promise<{ ok: true; runner: RunnerRef | null } | { ok: false; reason: string }> {
    const role = STEP_ROLES[stepName];
    if (!role) return { ok: true, runner: null };
    const resolved = await resolveRunner({ agentId, role, issue, runId });
    if (!resolved) {
      return {
        ok: false,
        reason: `No trusted ${role} runner record exists for thread ${agentId}.`,
      };
    }
    if (resolved.agentId !== agentId || resolved.role !== role) {
      return { ok: false, reason: `Trusted runner record does not match ${stepName} thread.` };
    }
    if (resolved.installation !== here || resolved.serverId !== null) {
      return { ok: false, reason: `Runner ${agentId} is not bound to local installation ${here}.` };
    }
    return { ok: true, runner: resolved };
  }

  function validateCommitStepFacts(
    stepName: "Review" | "Security review" | "Test-change review" | "Accept",
    snapshot: LiveRunRecordSnapshot,
    ticket: Ticket,
    reportedCommit: string | null,
    beforeN: number,
  ):
    | {
        ok: true;
        expectedHead: string;
        sensitivePaths: string[] | null;
        changedTests: string[] | null;
      }
    | { ok: false; reason: string } {
    const checksMove = checksMoveForTry(snapshot.graph, snapshot.moves, ticket.try, beforeN);
    const expectedHead = checksMove?.result.commit ?? null;
    if (!checksMove || !expectedHead || !FULL_COMMIT.test(expectedHead)) {
      return {
        ok: false,
        reason: `No verified Checks pass exists on try ${ticket.try} for ${stepName}.`,
      };
    }
    if (!reportedCommit || !FULL_COMMIT.test(reportedCommit)) {
      return {
        ok: false,
        reason: `${stepName} must explicitly report the 40-character commit id it inspected.`,
      };
    }
    if (reportedCommit !== expectedHead) {
      return {
        ok: false,
        reason: `${stepName} reported commit ${reportedCommit}, which does not match verified head ${expectedHead}.`,
      };
    }
    let sensitivePaths: string[] | null = null;
    if (stepName === "Security review") {
      sensitivePaths = verifiedActionList(snapshot.graph, snapshot.moves, {
        action: "factory-sensitive-files",
        expectedOutcome: "some",
        headSha: expectedHead,
        tryNumber: ticket.try,
        afterN: checksMove.n,
        beforeN,
        key: "sensitive_files",
      });
      if (!sensitivePaths?.length) {
        return {
          ok: false,
          reason: `No verified Sensitive files result exists for ${expectedHead} on try ${ticket.try}.`,
        };
      }
    }
    let changedTests: string[] | null = null;
    if (stepName === "Test-change review") {
      changedTests = verifiedActionList(snapshot.graph, snapshot.moves, {
        action: "factory-existing-tests",
        expectedOutcome: "changed",
        headSha: expectedHead,
        tryNumber: ticket.try,
        afterN: checksMove.n,
        beforeN,
        key: "changed_tests",
      });
      if (!changedTests?.length) {
        return {
          ok: false,
          reason: `No verified Existing tests result exists for ${expectedHead} on try ${ticket.try}.`,
        };
      }
    }
    return { ok: true, expectedHead, sensitivePaths, changedTests };
  }

  function prepareBuildEvidence(
    input: {
      issue: number;
      runId: string;
      stepName: "Build";
      ticket: Ticket;
      agentId: string;
      outcome: string;
      summary: string;
      values: StepFinish["values"];
      commit: string | null;
      improvements?: readonly string[];
    },
    runner: RunnerRef | null,
    ledger: GraphLiveLedger,
  ): { ok: true; prepared: PreparedStepEvidence } | { ok: false; reason: string } {
    if (!input.commit || !FULL_COMMIT.test(input.commit)) {
      return { ok: false, reason: "Build must report a 40-character commit id." };
    }
    const reservation = ledger.graphLiveGoReservations?.[input.issue];
    if (reservation && reservation.status !== "committed") {
      return { ok: false, reason: "Clear to build reservation is still pending." };
    }
    const planRevision =
      ledger.runtimeGo?.[input.issue]?.plan.revision ??
      ledger.graphLivePlans?.[input.issue]?.revision ??
      null;
    if (!planRevision) {
      return { ok: false, reason: "No committed plan revision exists for Build." };
    }
    return {
      ok: true,
      prepared: {
        ...input,
        runner,
        expectedHead: input.commit,
        planRevision,
        sensitivePaths: null,
        changedTests: null,
      },
    };
  }

  async function prepareStepEvidence(input: {
    issue: number;
    runId: string;
    stepName: LiveAgentStepName;
    ticket: Ticket;
    agentId: string;
    outcome: string;
    summary: string;
    values: StepFinish["values"];
    commit: string | null;
    snapshot: LiveRunRecordSnapshot;
    beforeN: number;
    improvements?: readonly string[];
  }): Promise<{ ok: true; prepared: PreparedStepEvidence } | { ok: false; reason: string }> {
    const { stepName, issue, runId, ticket, outcome, commit, snapshot, beforeN } = input;
    if (outcome === "out of date") {
      return {
        ok: true,
        prepared: {
          ...input,
          runner: null,
          expectedHead: null,
          planRevision: null,
          sensitivePaths: null,
          changedTests: null,
        },
      };
    }
    const runnerResult = await resolveTrustedRunner(stepName, input.agentId, issue, runId);
    if (!runnerResult.ok) return runnerResult;
    const ledger = (await state.read(projectId)) as GraphLiveLedger;

    if (stepName === "Plan") {
      const files = stringListValue(input.values, "files");
      if (!files.length) return { ok: false, reason: "Plan must name at least one file." };
      return {
        ok: true,
        prepared: {
          ...input,
          runner: null,
          expectedHead: null,
          planRevision: deterministicPlanRevision(issue, files, stepKey(runId, ticket)),
          sensitivePaths: null,
          changedTests: null,
        },
      };
    }
    if (stepName === "Judge the plan") {
      if (outcome === "go" && !ledger.graphLivePlans?.[issue]) {
        return { ok: false, reason: "No plan is recorded for this issue to approve." };
      }
      return {
        ok: true,
        prepared: {
          ...input,
          runner: null,
          expectedHead: null,
          planRevision: null,
          sensitivePaths: null,
          changedTests: null,
        },
      };
    }
    if (stepName === "Build") {
      return prepareBuildEvidence({ ...input, stepName }, runnerResult.runner, ledger);
    }
    const facts = validateCommitStepFacts(stepName, snapshot, ticket, commit, beforeN);
    if (!facts.ok) return facts;
    const verifiedBuild = ledger.graphLiveBuilds?.[issue];
    if (
      !verifiedBuild ||
      verifiedBuild.runId !== runId ||
      verifiedBuild.headSha !== facts.expectedHead
    ) {
      return {
        ok: false,
        reason: `No verified Build record matches run ${runId} and head ${facts.expectedHead}.`,
      };
    }
    return {
      ok: true,
      prepared: {
        ...input,
        runner: runnerResult.runner,
        expectedHead: facts.expectedHead,
        planRevision: verifiedBuild.planRevision,
        sensitivePaths: facts.sensitivePaths,
        changedTests: facts.changedTests,
      },
    };
  }

  async function commitPreparedEvidence(prepared: PreparedStepEvidence): Promise<EvidenceVerdict> {
    const { stepName, issue, runId, ticket, outcome, summary, values, commit, runner } = prepared;
    if (outcome === "out of date") return { ok: true };
    if (stepName === "Plan") {
      return evidence.recordPlan({
        issue,
        files: stringListValue(values, "files"),
        revision: prepared.planRevision ?? undefined,
      });
    }
    if (stepName === "Judge the plan") {
      return evidence.recordPlanApproval({ issue, approved: outcome === "go" });
    }
    if (stepName === "Build") {
      if (!runner) return { ok: false, reason: "Build runner is required." };
      return evidence.recordBuild({
        issue,
        repository,
        runId,
        headSha: commit ?? "",
        runner,
        planRevision: prepared.planRevision ?? undefined,
        ticketKey: stepKey(runId, ticket),
      });
    }
    if (!runner || !prepared.expectedHead) {
      return { ok: false, reason: `Missing verified runner or commit for ${stepName}.` };
    }
    if (stepName === "Review") {
      return evidence.recordReview({
        issue,
        runId,
        planRevision: prepared.planRevision ?? undefined,
        expectedHead: prepared.expectedHead,
        reportedCommit: commit,
        approved: outcome === "approved",
        findings: summary,
        runner,
      });
    }
    if (stepName === "Security review") {
      return evidence.recordSecurityReview({
        issue,
        runId,
        planRevision: prepared.planRevision ?? undefined,
        expectedHead: prepared.expectedHead,
        reportedCommit: commit,
        approved: outcome === "approved",
        sensitivePaths: prepared.sensitivePaths ?? [],
        findings: summary,
        runner,
      });
    }
    if (stepName === "Test-change review") {
      return evidence.recordTestChangeReview({
        issue,
        runId,
        planRevision: prepared.planRevision ?? undefined,
        expectedHead: prepared.expectedHead,
        reportedCommit: commit,
        approved: outcome === "approved",
        changedTests: prepared.changedTests ?? [],
        findings: summary,
        runner,
      });
    }
    return evidence.recordAcceptance({
      issue,
      runId,
      planRevision: prepared.planRevision ?? undefined,
      expectedHead: prepared.expectedHead,
      reportedCommit: commit,
      outcome: acceptanceOutcomeOf(outcome),
      improvements: prepared.improvements,
      runner,
    });
  }

  async function reconcileAcceptedMoves(
    issue: number,
    snapshot: LiveRunRecordSnapshot,
  ): Promise<void> {
    const { start, moves, graph } = snapshot;
    for (const move of moves) {
      if (move.move !== "finished") continue;
      const stepName = stepAt(graph, move.ticket.place)?.name;
      if (!isLiveAgentStep(stepName)) continue;
      const agentId = threadOfLink(linkOf(moves, move.ticket));
      if (!agentId) continue;
      const prepared = await prepareStepEvidence({
        issue,
        runId: start.runId,
        stepName,
        ticket: move.ticket,
        agentId,
        outcome: move.outcome,
        summary: move.result.summary,
        values: move.result.values,
        commit: move.result.commit,
        snapshot,
        beforeN: move.n,
      });
      if (prepared.ok) {
        await commitPreparedEvidence(prepared.prepared);
      }
    }
  }

  async function updatePauseRecord(
    issue: number,
    runId: string,
    patch: { factoryPauseMoveN?: number | null; pendingFactoryPause?: boolean },
  ): Promise<void> {
    await state.mutate(projectId, (raw) => {
      const current = (raw as GraphLiveLedger).graphLiveRuns?.[issue];
      if (current?.runId !== runId) return;
      if (patch.factoryPauseMoveN !== undefined) {
        current.factoryPauseMoveN = patch.factoryPauseMoveN;
      }
      if (patch.pendingFactoryPause !== undefined) {
        current.pendingFactoryPause = patch.pendingFactoryPause;
      }
    });
  }

  function isFactoryPause(move: PausedMove | null): move is PausedMove {
    return move !== null && move.by.kind === "service" && move.by.service === serviceName;
  }

  async function pauseForFactory(
    latestRecord: LiveIssueRunRecord,
    active: PausedMove | null,
  ): Promise<void> {
    const { issue, runId } = latestRecord;
    bridge.revokeRun(runId);
    if (active) {
      const factoryOwned =
        isFactoryPause(active) &&
        (latestRecord.pendingFactoryPause || latestRecord.factoryPauseMoveN === active.n);
      if (factoryOwned) {
        await updatePauseRecord(issue, runId, {
          factoryPauseMoveN: active.n,
          pendingFactoryPause: false,
        });
      } else if (latestRecord.pendingFactoryPause) {
        await updatePauseRecord(issue, runId, { pendingFactoryPause: false });
      }
      return;
    }
    await updatePauseRecord(issue, runId, { pendingFactoryPause: true });
    await runs.pauseRun(runId, serviceActor);
    const after = activePauseMove((await readRunRecord(runId)).moves);
    if (isFactoryPause(after)) {
      await updatePauseRecord(issue, runId, {
        factoryPauseMoveN: after.n,
        pendingFactoryPause: false,
      });
    } else {
      await updatePauseRecord(issue, runId, { pendingFactoryPause: false });
    }
  }

  async function resumeIfOwned(
    latestRecord: LiveIssueRunRecord,
    active: PausedMove | null,
  ): Promise<void> {
    const { issue, runId } = latestRecord;
    const ownedMoveN =
      latestRecord.pendingFactoryPause && isFactoryPause(active)
        ? active.n
        : latestRecord.factoryPauseMoveN;

    const clearOwned = () =>
      updatePauseRecord(issue, runId, { factoryPauseMoveN: null, pendingFactoryPause: false });

    if (!active) {
      if (latestRecord.factoryPauseMoveN !== null || latestRecord.pendingFactoryPause) {
        await clearOwned();
      }
      bridge.authorizeRun(runId);
      return;
    }

    // Only resume when the exact durable pause move Factory owns is STILL the active pause.
    if (ownedMoveN === null || active.n !== ownedMoveN || !isFactoryPause(active)) {
      if (latestRecord.factoryPauseMoveN !== null || latestRecord.pendingFactoryPause) {
        await clearOwned();
      }
      // Run is qualified and not held; keep owner's manual pause intact, but allow resume if owner unpauses.
      bridge.authorizeRun(runId);
      return;
    }

    if (latestRecord.pendingFactoryPause) {
      await updatePauseRecord(issue, runId, {
        factoryPauseMoveN: ownedMoveN,
        pendingFactoryPause: false,
      });
    }

    bridge.authorizeRun(runId);
    let verdict;
    try {
      verdict = await runs.resumeRun(runId, serviceActor);
    } catch (error) {
      bridge.revokeRun(runId);
      throw error;
    }
    if (verdict.kind === "done") {
      await clearOwned();
      if (withheldAtRecovery.delete(runId)) await bridge.recoverAuthorized();
      return;
    }
    if (verdict.kind === "already") {
      if (!activePauseMove((await readRunRecord(runId)).moves)) {
        await clearOwned();
        if (withheldAtRecovery.delete(runId)) await bridge.recoverAuthorized();
      }
      return;
    }
    // Refused: keep factoryPauseMoveN intact and withhold authorization while paused.
    bridge.revokeRun(runId);
  }

  async function syncOneRun(record: LiveIssueRunRecord, allowRun: boolean): Promise<void> {
    await inPauseTurn(record.runId, async () => {
      const summary = await runs.summarizeRun(record.runId);
      if (
        !summary ||
        summary.state === "ended" ||
        summary.state === "stopping" ||
        summary.state === "damaged"
      ) {
        bridge.revokeRun(record.runId);
        return;
      }
      const freshLedger = (await state.read(projectId)) as GraphLiveLedger;
      const latestRecord = freshLedger.graphLiveRuns?.[record.issue];
      if (latestRecord?.runId !== record.runId) return;
      const active = activePauseMove((await readRunRecord(record.runId)).moves);
      if (!allowRun) {
        await pauseForFactory(latestRecord, active);
        return;
      }
      await resumeIfOwned(latestRecord, active);
    });
  }

  async function liveBindingAllows(
    graph: { id: string; version: number },
    issue: number,
  ): Promise<boolean> {
    const [qualified, projectPaused, rawLedger] = await Promise.all([
      bindings.read(project),
      isProjectPaused(),
      state.read(projectId),
    ]);
    if (qualified.kind !== "live" || projectPaused) return false;
    if (
      qualified.binding.graph.id !== graph.id ||
      qualified.binding.graph.version !== graph.version
    ) {
      return false;
    }
    return !isOnHold(rawLedger as GraphLiveLedger, issue, now());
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
      const runKey = scopedRunKey({
        projectId,
        repository,
        issue: input.issue,
        graph,
        setAt,
        suffix: input.runKey,
      });

      const verdict = await bridge.withPendingStart(input.issue, graph, () =>
        runs.startServiceRun({
          service: serviceName,
          graphId: graph.id,
          graphVersion: graph.version,
          request: input.request,
          runKey,
          directory: input.directory,
          ...(input.allowedRootDirectory !== undefined
            ? { allowedRootDirectory: input.allowedRootDirectory }
            : {}),
          ...(input.questionAgentId ? { questionAgentId: input.questionAgentId } : {}),
          runsCommandsFreely: true,
          allowBuiltInActions: true,
          workItem: { kind: "issue", repository, number: input.issue },
          ...(input.expectedFiles ? { expectedFiles: input.expectedFiles } : {}),
        }),
      );

      if (verdict.kind === "refused") return verdict;

      if (verdict.kind === "already") {
        let existingStart: RunStart;
        try {
          existingStart = (await readRunRecord(verdict.runId)).start;
        } catch {
          return { kind: "refused", reason: "Existing run record could not be verified." };
        }
        const mismatch = verifyExistingStartMatches(existingStart, {
          serviceName,
          repository,
          issue: input.issue,
          graph,
        });
        if (mismatch) return { kind: "refused", reason: mismatch };
      }

      bridge.authorizeRun(verdict.runId);
      await state.mutate(projectId, (raw) => {
        const liveLedger = raw as GraphLiveLedger;
        const existing = liveLedger.graphLiveRuns?.[input.issue];
        if (existing?.runId === verdict.runId) return;
        (liveLedger.graphLiveRuns ??= {})[input.issue] = {
          issue: input.issue,
          runId: verdict.runId,
          graph,
          startedAt: now().toISOString(),
          factoryPauseMoveN: null,
        };
      });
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
      if (input.thread.labels[GRAPH_RUN_LABEL] !== tracked.runId) {
        return {
          kind: "refused",
          reason: `Thread ${input.thread.agentId} does not belong to issue #${input.issue}'s live run.`,
        };
      }
      const labelTicket = ticketOfLabel(input.thread.labels[GRAPH_TICKET_LABEL]);
      if (!labelTicket) {
        return { kind: "refused", reason: "Thread is missing a valid graph step ticket label." };
      }
      if (input.finish.step !== null && input.finish.step !== stepKey(tracked.runId, labelTicket)) {
        return {
          kind: "refused",
          reason: "Finish step id does not match the thread's open ticket.",
        };
      }

      return inFinishTurn(tracked.runId, async (): Promise<StepFinishVerdict> => {
        const snapshot = await readRunRecord(tracked.runId);
        const actualStepName = stepAt(snapshot.graph, labelTicket.place)?.name;
        if (actualStepName !== input.stepName) {
          return {
            kind: "refused",
            reason: `Thread ticket is for step "${actualStepName ?? labelTicket.place}", not "${input.stepName}".`,
          };
        }

        const alreadyFinished = finishedOf(snapshot.moves, labelTicket);
        if (alreadyFinished) {
          return { kind: "already", outcome: alreadyFinished.outcome };
        }

        const openTickets = decide(snapshot.graph, snapshot.moves).open;
        const isOpen = openTickets.some((ticket) => sameTicket(ticket, labelTicket));
        const linkedAgent = threadOfLink(linkOf(snapshot.moves, labelTicket));
        if (!isOpen || linkedAgent !== input.thread.agentId) {
          return {
            kind: "refused",
            reason: `Step "${input.stepName}" is not open for thread ${input.thread.agentId}.`,
          };
        }

        const judged = judgeFinish(snapshot.graph, snapshot.moves, {
          ticket: labelTicket,
          outcome: input.finish.outcome,
          result: {
            summary: input.finish.summary,
            values: input.finish.values,
            commit: input.finish.commit,
            attachments: [],
          },
        });
        if (judged.kind === "refused") return judged;
        if (judged.kind === "already") {
          return { kind: "already", outcome: judged.finished.outcome };
        }

        const preValidated = await prepareStepEvidence({
          issue: input.issue,
          runId: tracked.runId,
          stepName: input.stepName,
          ticket: labelTicket,
          agentId: input.thread.agentId,
          outcome: input.finish.outcome,
          summary: input.finish.summary,
          values: input.finish.values,
          commit: input.finish.commit,
          snapshot,
          beforeN: Number.MAX_SAFE_INTEGER,
          improvements: input.improvements,
        });
        if (!preValidated.ok) {
          return { kind: "refused", reason: preValidated.reason };
        }

        return bridge.inEvidenceCommit(tracked.runId, async () => {
          const verdict = await runs.finishStep(input.thread, input.finish);
          if (verdict.kind !== "accepted") return verdict;

          const afterSnapshot = await readRunRecord(tracked.runId);
          const acceptedMove = finishedOf(afterSnapshot.moves, labelTicket);
          if (!acceptedMove) return verdict;

          const authoritative = await prepareStepEvidence({
            issue: input.issue,
            runId: tracked.runId,
            stepName: input.stepName,
            ticket: labelTicket,
            agentId: input.thread.agentId,
            outcome: acceptedMove.outcome,
            summary: acceptedMove.result.summary,
            values: acceptedMove.result.values,
            commit: acceptedMove.result.commit,
            snapshot: afterSnapshot,
            beforeN: acceptedMove.n,
            improvements: input.improvements,
          });
          if (authoritative.ok) {
            await commitPreparedEvidence(authoritative.prepared);
          }
          return verdict;
        });
      });
    },

    async syncHoldAndPause(issue?: number): Promise<void> {
      const ledger = (await state.read(projectId)) as GraphLiveLedger;
      const entries = Object.values(ledger.graphLiveRuns ?? {}).filter(
        (entry) => issue === undefined || entry.issue === issue,
      );
      for (const entry of entries) {
        const allow = await liveBindingAllows(entry.graph, entry.issue);
        await syncOneRun(entry, allow);
      }
    },

    /**
     * Factory-owned recovery: reconciles stranded run starts and accepted moves on disk, enforces
     * current live qualification, project pauses, and issue holds BEFORE allowing step dispatch,
     * and pauses/withholds any unqualified or held runs instead of dispatching them.
     */
    async recover(): Promise<void> {
      bridge.clearAuthorizedRuns();
      const { starts } = await listRunStarts();
      const ours = starts
        .filter(
          (start) =>
            starterServiceOf(start) === serviceName &&
            start.workItem?.kind === "issue" &&
            start.workItem.repository.toLowerCase() === repository.toLowerCase(),
        )
        .toSorted((left, right) => left.startedAt.localeCompare(right.startedAt));

      const activeEntries: LiveIssueRunRecord[] = [];
      for (const start of ours) {
        if (start.workItem?.kind !== "issue") continue;
        const issue = start.workItem.number;
        let snapshot: LiveRunRecordSnapshot;
        try {
          snapshot = await readRunRecord(start.runId);
        } catch {
          continue;
        }
        const decision = decide(snapshot.graph, snapshot.moves);
        if (decision.ended !== null) continue;

        const entry = await state.mutate(projectId, (raw): LiveIssueRunRecord => {
          const liveLedger = raw as GraphLiveLedger;
          const existing = liveLedger.graphLiveRuns?.[issue];
          if (existing?.runId === start.runId) return structuredClone(existing);
          const created: LiveIssueRunRecord = {
            issue,
            runId: start.runId,
            graph: start.graph,
            startedAt: start.startedAt,
            factoryPauseMoveN: null,
          };
          (liveLedger.graphLiveRuns ??= {})[issue] = created;
          return structuredClone(created);
        });
        await reconcileAcceptedMoves(issue, snapshot);
        activeEntries.push(entry);
      }

      withheldAtRecovery.clear();
      for (const entry of activeEntries) {
        const allow = await liveBindingAllows(entry.graph, entry.issue);
        if (!allow) withheldAtRecovery.add(entry.runId);
        await syncOneRun(entry, allow);
      }

      await bridge.recoverAuthorized();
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
 * Raw `runs.recover()` is withheld; recovery goes exclusively through `runner.recover()`.
 * Kept strictly inside `factory/lean/graph-live/` and never called by `bootstrap.ts` or
 * `runs/daemon/open.ts`.
 */
export function createLiveFactoryRunService(
  options: LiveFactoryRunServiceOptions,
): LiveFactoryRunServiceHandle {
  let factsRef: RunFacts | null = null;
  const authorizedRuns = new Set<string>();
  const pendingStarts = new Map<number, { id: string; version: number }>();
  const evidenceCommits = new Map<string, Promise<void>>();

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

  function isRunAuthorized(run: RunStart): boolean {
    if (authorizedRuns.has(run.runId)) return true;
    if (run.workItem?.kind !== "issue") return false;
    if (run.workItem.repository.toLowerCase() !== options.project.repository.toLowerCase()) {
      return false;
    }
    const pending = pendingStarts.get(run.workItem.number);
    return (
      pending !== undefined && pending.id === run.graph.id && pending.version === run.graph.version
    );
  }

  const rawRuns = createRunService({
    home: options.home,
    now: options.now,
    elapsedMs: options.elapsedMs,
    actions: new Set(FACTORY_ACTIONS),
    claimsFor: options.claimsFor,
    isLeanOn: options.isLeanOn,
    overlap: options.overlap,
    mayWork: isRunAuthorized,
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
      const gatedActions: DoerPort = {
        start(start) {
          const waiting = evidenceCommits.get(start.run.runId);
          return waiting ? waiting.then(() => actions.start(start)) : actions.start(start);
        },
        async check(check) {
          const waiting = evidenceCommits.get(check.run.runId);
          if (waiting) await waiting;
          await actions.check(check);
        },
        stop: (stop) => actions.stop(stop),
      };
      return {
        doers: { ...base.doers, agent: agentWithReuse },
        action: gatedActions,
        questions: base.questions,
        hasBegun: base.hasBegun,
        noticeBriefs: base.noticeBriefs,
        async close() {
          await Promise.all([actions.close(), base.close()]);
        },
      };
    },
  });

  const { recover: rawRecover, ...publicRuns } = rawRuns;

  return {
    runs: publicRuns,
    async readRunRecord(runId: string): Promise<LiveRunRecordSnapshot> {
      if (!factsRef) throw new Error("Run service is not initialized.");
      const record = await factsRef.readRunRecord(runId);
      const graph = await factsRef.loadGraph(record.start.graph.id, record.start.graph.version);
      return { start: record.start, moves: record.moves, graph };
    },
    listRunStarts() {
      if (!factsRef) throw new Error("Run service is not initialized.");
      return factsRef.listRunStarts();
    },
    bridge: {
      authorizeRun(runId) {
        authorizedRuns.add(runId);
      },
      revokeRun(runId) {
        authorizedRuns.delete(runId);
      },
      clearAuthorizedRuns() {
        authorizedRuns.clear();
      },
      async withPendingStart(issue, graph, work) {
        pendingStarts.set(issue, graph);
        try {
          return await work();
        } finally {
          pendingStarts.delete(issue);
        }
      },
      async inEvidenceCommit(runId, work) {
        let release = () => {};
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        const previous = evidenceCommits.get(runId);
        const chained = previous ? previous.then(() => gate) : gate;
        evidenceCommits.set(runId, chained);
        try {
          return await work();
        } finally {
          release();
          if (evidenceCommits.get(runId) === chained) {
            evidenceCommits.delete(runId);
          }
        }
      },
      recoverAuthorized: () => rawRecover(),
    },
  };
}
