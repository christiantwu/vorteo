import { createHash } from "node:crypto";
import type { ReviewAccountSelection } from "../accounts.js";
import type { MergeEvidence } from "../merge-gate.js";
import { sameFiles } from "../plan-rules.js";
import type { SecurityReviewEvidence } from "../review-evidence.js";
import type {
  Acceptance,
  AdmissionFacts,
  Installation,
  LeanStateStore,
  Lease,
  PullFacts,
  RunnerRef,
  RunnerRole,
} from "../types.js";
import type { FactoryRecord } from "./ports.js";

/**
 * Records verified graph-step outcomes into Factory's persisted ledger and constructs
 * `MergeEvidence` directly from those ledger entries for untouched `merge-gate.ts`.
 * Every check fails closed on missing verified Builds, missing or mismatched commit pins,
 * untrusted/closed runners, or evidence from another Build attempt/run/plan.
 */

const FULL_COMMIT = /^[0-9a-f]{40}$/u;
type Plan = NonNullable<AdmissionFacts["plan"]>;

export interface LiveGoReservation {
  plan: Plan;
  status: "pending" | "committed";
  at: string;
  /** Unique token binding a pending reservation to the exact settlement call. */
  token?: string;
}

export interface LiveBuildEvidenceRecord {
  issue: number;
  runId: string;
  planRevision: string;
  headSha: string;
  leadAgentId: string;
  ticketKey?: string;
  recordedAt: string;
}

export interface ScopedEvidenceBinding {
  runId: string;
  planRevision: string;
  headSha: string;
  agentId: string;
}

export interface TestChangeReviewRecord {
  issue: number;
  runId: string;
  planRevision: string;
  headSha: string;
  approved: boolean;
  reviewer: RunnerRef;
  changedTests: string[];
  findings: string;
  reviewedAt: string;
}

export interface LiveBuildThreadRecord {
  issue: number;
  repository: string;
  runId: string;
  agentId: string;
  providerType: string | null;
  account: string | null;
  accountDefinition: string | null;
  openedAt: string;
  attempt: number;
  /** Per-ticket mode (`stepKey(runId, ticket)` -> `"original"` | `"repair"`). */
  tickets?: Record<string, "original" | "repair">;
}

export interface LiveIssueRunRecord {
  issue: number;
  runId: string;
  graph: { id: string; version: number };
  startedAt: string;
  /** Exact move number `n` of the `paused` move owned by Factory, or null when none. */
  factoryPauseMoveN: number | null;
  /** Set before calling `pauseRun` so a crash before recording `factoryPauseMoveN` reconciles. */
  pendingFactoryPause?: boolean;
}

export interface GraphLiveLedger extends FactoryRecord {
  runtimeSecurityReviews?: Record<
    string,
    {
      binding: { headSha: string; sensitivePaths: string[] };
      evidence: SecurityReviewEvidence;
    }
  >;
  graphLivePlans?: Record<string, Plan>;
  graphLiveGoReservations?: Record<string, LiveGoReservation>;
  graphLiveBuilds?: Record<string, LiveBuildEvidenceRecord>;
  graphLiveReviewBindings?: Record<string, ScopedEvidenceBinding>;
  graphLiveSecurityBindings?: Record<string, ScopedEvidenceBinding>;
  graphLiveAcceptanceBindings?: Record<string, ScopedEvidenceBinding>;
  graphLiveTestReviews?: Record<string, TestChangeReviewRecord>;
  graphLiveBuildThreads?: Record<string, LiveBuildThreadRecord>;
  graphLiveBuildThreadsByRun?: Record<string, LiveBuildThreadRecord>;
  graphLiveRuns?: Record<string, LiveIssueRunRecord>;
}

export type EvidenceVerdict = { ok: true } | { ok: false; reason: string };

export interface EvidenceBridgeOptions {
  projectId: string;
  here: Installation;
  state: LeanStateStore;
  now(): Date;
}

export function isRepoRelativePath(value: string): boolean {
  if (!value || value.startsWith("/") || value.includes("\0") || /[\r\n]/u.test(value)) {
    return false;
  }
  return value
    .split("/")
    .every((part) => part && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
}

export function validatePlanFiles(
  files: readonly string[],
): { ok: true; files: string[] } | { ok: false; reason: string } {
  const uniqueFiles = [...new Set(files.map((file) => file.trim()).filter(Boolean))];
  if (!uniqueFiles.length || !uniqueFiles.every(isRepoRelativePath)) {
    return {
      ok: false,
      reason: "Plan must list at least one valid repository-relative file path.",
    };
  }
  return { ok: true, files: uniqueFiles };
}

function samePathSet(left: readonly string[], right: readonly string[]): boolean {
  const a = [...new Set(left)].sort();
  const b = [...new Set(right)].sort();
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

export function validateTrustedRunner(
  runner: RunnerRef,
  here: Installation,
  expectedRole: RunnerRole,
): string | null {
  if (!runner.agentId.trim()) return "Runner agentId is required.";
  if (runner.role !== expectedRole) {
    return `Runner ${runner.agentId} has role "${runner.role}", expected "${expectedRole}".`;
  }
  if (runner.installation !== here || runner.serverId !== null) {
    return `Runner ${runner.agentId} is not a local runner bound to installation ${here}.`;
  }
  if (!runner.providerType?.trim() || !runner.accountDefinition?.trim()) {
    return `Runner ${runner.agentId} is missing verified provider or account metadata.`;
  }
  if (!Number.isSafeInteger(runner.attempt) || runner.attempt < 1) {
    return `Runner ${runner.agentId} has an invalid attempt number.`;
  }
  if (!Number.isFinite(Date.parse(runner.openedAt))) {
    return `Runner ${runner.agentId} has an invalid openedAt timestamp.`;
  }
  return null;
}

export function checkExistingRunnerConsistency(
  existing: GraphLiveLedger["runners"][string],
  issue: number,
  here: Installation,
  runner: RunnerRef,
  expectedRole: RunnerRole,
): string | null {
  if (existing.closedAt !== null) {
    return `Runner ${runner.agentId} is already closed and cannot be revived.`;
  }
  if (existing.issue !== issue || existing.role !== expectedRole) {
    return `Runner ${runner.agentId} is already bound to another issue or role.`;
  }
  if (
    existing.installation !== here ||
    existing.serverId !== null ||
    existing.providerType !== runner.providerType ||
    existing.accountDefinition !== runner.accountDefinition ||
    existing.account !== runner.account
  ) {
    return `Runner ${runner.agentId} metadata does not match its recorded ledger binding.`;
  }
  return null;
}

function bindTrustedRunner(
  ledger: GraphLiveLedger,
  issue: number,
  here: Installation,
  runner: RunnerRef,
  expectedRole: RunnerRole,
): { ok: true; runner: RunnerRef } | { ok: false; reason: string } {
  const shapeProblem = validateTrustedRunner(runner, here, expectedRole);
  if (shapeProblem) return { ok: false, reason: shapeProblem };
  const existing = ledger.runners[runner.agentId];
  if (existing) {
    const mismatch = checkExistingRunnerConsistency(existing, issue, here, runner, expectedRole);
    if (mismatch) return { ok: false, reason: mismatch };
    return { ok: true, runner: existing };
  }
  const bound: RunnerRef = {
    agentId: runner.agentId,
    role: expectedRole,
    installation: here,
    serverId: null,
    account: runner.account,
    accountDefinition: runner.accountDefinition,
    providerType: runner.providerType,
    openedAt: runner.openedAt,
    attempt: runner.attempt,
  };
  ledger.runners[runner.agentId] = {
    ...bound,
    issue,
    closedAt: null,
    closeReason: null,
  };
  return { ok: true, runner: bound };
}

function checkHeadPin(
  expectedHead: string,
  reportedCommit: string | null | undefined,
): string | null {
  if (!FULL_COMMIT.test(expectedHead)) {
    return "A verified 40-character commit id is required to record review or acceptance evidence.";
  }
  if (!reportedCommit || !FULL_COMMIT.test(reportedCommit)) {
    return "Step must explicitly report the 40-character commit id it reviewed or accepted.";
  }
  if (reportedCommit !== expectedHead) {
    return `Step reported commit ${reportedCommit}, which does not match reviewed head ${expectedHead}.`;
  }
  return null;
}

function findBoundRunner(
  ledger: GraphLiveLedger,
  issue: number,
  here: Installation,
  agentId: string | undefined,
  role: RunnerRole,
): RunnerRef | null {
  if (!agentId) return null;
  const candidate = ledger.runners[agentId];
  if (
    !candidate ||
    candidate.issue !== issue ||
    candidate.role !== role ||
    candidate.installation !== here ||
    candidate.serverId !== null
  ) {
    return null;
  }
  return candidate;
}

function requireVerifiedBuild(
  ledger: GraphLiveLedger,
  issue: number,
  here: Installation,
  expectedHead: string,
  scope?: { runId?: string; planRevision?: string },
): { ok: true; build: LiveBuildEvidenceRecord; lead: RunnerRef } | { ok: false; reason: string } {
  const build = ledger.graphLiveBuilds?.[issue];
  if (!build) {
    return { ok: false, reason: "No verified Build record exists for this issue." };
  }
  if (build.headSha !== expectedHead) {
    return {
      ok: false,
      reason: `Verified Build head (${build.headSha}) does not match reviewed head (${expectedHead}).`,
    };
  }
  const builderHead = ledger.runtimeBuilderHead?.[issue];
  if (
    !builderHead ||
    builderHead.head !== expectedHead ||
    builderHead.planId !== build.planRevision
  ) {
    return { ok: false, reason: "Verified Build head does not match Factory's builder record." };
  }
  if (scope?.runId !== undefined && build.runId !== scope.runId) {
    return { ok: false, reason: "Verified Build belongs to a different graph run." };
  }
  if (scope?.planRevision !== undefined && build.planRevision !== scope.planRevision) {
    return { ok: false, reason: "Verified Build belongs to a different plan revision." };
  }
  const lead = findBoundRunner(ledger, issue, here, build.leadAgentId, "lead");
  if (!lead) {
    return { ok: false, reason: "Verified Build has no valid local Lead binding." };
  }
  return { ok: true, build, lead };
}

function clearCommitEvidence(ledger: GraphLiveLedger, issue: number): void {
  if (ledger.localVerdicts) delete ledger.localVerdicts[issue];
  if (ledger.runtimeSecurityReviews) delete ledger.runtimeSecurityReviews[issue];
  if (ledger.graphLiveTestReviews) delete ledger.graphLiveTestReviews[issue];
  if (ledger.graphLiveReviewBindings) delete ledger.graphLiveReviewBindings[issue];
  if (ledger.graphLiveSecurityBindings) delete ledger.graphLiveSecurityBindings[issue];
  if (ledger.graphLiveAcceptanceBindings) delete ledger.graphLiveAcceptanceBindings[issue];
}

function matchesScope(
  binding: ScopedEvidenceBinding | undefined,
  build: LiveBuildEvidenceRecord,
  agentId: string,
): boolean {
  return (
    binding !== undefined &&
    binding.runId === build.runId &&
    binding.planRevision === build.planRevision &&
    binding.headSha === build.headSha &&
    binding.agentId === agentId
  );
}

function resolvePlanRevision(
  ledger: GraphLiveLedger,
  issue: number,
  explicit: string | undefined,
): string {
  const fromExplicit = explicit?.trim();
  if (fromExplicit) return fromExplicit;
  const fromGo = ledger.runtimeGo?.[issue]?.plan.revision?.trim();
  if (fromGo) return fromGo;
  return ledger.graphLivePlans?.[issue]?.revision?.trim() ?? "";
}

export function samePlanIdentity(left: Plan, right: Plan): boolean {
  return (left.revision ?? null) === (right.revision ?? null) && sameFiles(left.files, right.files);
}

export function runtimeGoMatchesReservation(
  ledger: GraphLiveLedger,
  issue: number,
  reservation: Pick<LiveGoReservation, "plan" | "at">,
): boolean {
  const go = ledger.runtimeGo?.[issue];
  return Boolean(go && go.at === reservation.at && samePlanIdentity(go.plan, reservation.plan));
}

export function goReservationProblem(
  ledger: GraphLiveLedger,
  issue: number,
  options: { allowUnreservedStandalone?: boolean; expectedPlanRevision?: string } = {},
): string | null {
  if (options.expectedPlanRevision !== undefined && !options.expectedPlanRevision.trim()) {
    return "Explicit plan revision cannot be blank.";
  }
  const reservation = ledger.graphLiveGoReservations?.[issue];
  if (!reservation) {
    return options.allowUnreservedStandalone
      ? null
      : "No committed Clear to build reservation exists for this issue.";
  }
  if (reservation.status !== "committed") {
    return "Clear to build reservation has not been committed.";
  }
  if (!runtimeGoMatchesReservation(ledger, issue, reservation)) {
    return "Clear to build go record is missing or does not match the committed reservation.";
  }
  const committedRevision = reservation.plan.revision?.trim() ?? "";
  if (!committedRevision) {
    return "Committed Clear to build reservation is missing a plan revision.";
  }
  if (
    options.expectedPlanRevision !== undefined &&
    committedRevision !== options.expectedPlanRevision.trim()
  ) {
    return `Plan revision "${options.expectedPlanRevision.trim()}" does not match the committed Clear to build reservation.`;
  }
  return null;
}

function isSameBuild(
  prev: LiveBuildEvidenceRecord | undefined,
  next: { runId: string; planRevision: string; headSha: string; leadAgentId: string },
): boolean {
  return (
    prev !== undefined &&
    prev.runId === next.runId &&
    prev.planRevision === next.planRevision &&
    prev.headSha === next.headSha &&
    prev.leadAgentId === next.leadAgentId
  );
}

export function deterministicPlanRevision(
  issue: number,
  files: readonly string[],
  scopeKey: string,
): string {
  const uniqueFiles = [...new Set(files.map((file) => file.trim()).filter(Boolean))].toSorted();
  return createHash("sha256")
    .update(JSON.stringify([issue, scopeKey, uniqueFiles]))
    .digest("hex");
}

export function createFactoryEvidenceBridge({
  projectId,
  here,
  state,
  now,
}: EvidenceBridgeOptions) {
  function mutate(change: (ledger: GraphLiveLedger) => EvidenceVerdict): Promise<EvidenceVerdict> {
    return state.mutate(projectId, (rawLedger) => change(rawLedger as GraphLiveLedger));
  }

  return {
    recordPlan(input: {
      issue: number;
      files: readonly string[];
      revision?: string;
      heavy?: boolean;
      postedAt?: string;
    }): Promise<EvidenceVerdict> {
      const validated = validatePlanFiles(input.files);
      if (!validated.ok) return Promise.resolve(validated);
      const uniqueFiles = validated.files;
      return mutate((ledger) => {
        const postedAt = input.postedAt ?? now().toISOString();
        const revision =
          input.revision ?? deterministicPlanRevision(input.issue, uniqueFiles, postedAt);
        const existing = ledger.graphLivePlans?.[input.issue];
        if (existing?.revision === revision) return { ok: true };
        const plan: Plan = {
          revision,
          files: uniqueFiles,
          heavy: input.heavy === true,
          postedAt,
        };
        (ledger.graphLivePlans ??= {})[input.issue] = plan;
        if (!ledger.runtimeGo?.[input.issue] && ledger.runtimePlanApproval) {
          delete ledger.runtimePlanApproval[input.issue];
        }
        return { ok: true };
      });
    },

    recordPlanApproval(input: {
      issue: number;
      approved: boolean;
      plan?: Plan;
    }): Promise<EvidenceVerdict> {
      return mutate((ledger) => {
        if (!input.approved) {
          if (ledger.runtimePlanApproval) delete ledger.runtimePlanApproval[input.issue];
          return { ok: true };
        }
        const plan = input.plan ?? ledger.graphLivePlans?.[input.issue];
        if (!plan) {
          return { ok: false, reason: "No plan is recorded for this issue to approve." };
        }
        (ledger.runtimePlanApproval ??= {})[input.issue] = structuredClone(plan);
        return { ok: true };
      });
    },

    recordBuild(input: {
      issue: number;
      repository?: string;
      runId: string;
      headSha: string;
      runner: RunnerRef;
      planRevision?: string;
      ticketKey?: string;
      /** Explicit compatibility opt-in for standalone evidence fixtures without Clear to build. */
      allowUnreservedStandalone?: boolean;
    }): Promise<EvidenceVerdict> {
      if (!FULL_COMMIT.test(input.headSha)) {
        return Promise.resolve({
          ok: false,
          reason: `Build must report a 40-character commit id, got "${input.headSha}".`,
        });
      }
      if (!input.runId.trim()) {
        return Promise.resolve({ ok: false, reason: "Build runId is required." });
      }
      return mutate((ledger) => {
        const goProblem = goReservationProblem(ledger, input.issue, {
          allowUnreservedStandalone: input.allowUnreservedStandalone,
          expectedPlanRevision: input.planRevision,
        });
        if (goProblem) return { ok: false, reason: goProblem };
        const planRevision = resolvePlanRevision(ledger, input.issue, input.planRevision);
        if (!planRevision) {
          return { ok: false, reason: "A verified plan revision is required to record Build." };
        }
        const bound = bindTrustedRunner(ledger, input.issue, here, input.runner, "lead");
        if (!bound.ok) return bound;

        const leadAgentId = bound.runner.agentId;
        const prevBuild = ledger.graphLiveBuilds?.[input.issue];
        if (
          !isSameBuild(prevBuild, {
            runId: input.runId,
            planRevision,
            headSha: input.headSha,
            leadAgentId,
          })
        ) {
          clearCommitEvidence(ledger, input.issue);
        }
        const buildRecord: LiveBuildEvidenceRecord = {
          issue: input.issue,
          runId: input.runId,
          planRevision,
          headSha: input.headSha,
          leadAgentId,
          recordedAt: now().toISOString(),
        };
        if (input.ticketKey) buildRecord.ticketKey = input.ticketKey;
        ledger.graphLiveBuilds = { ...ledger.graphLiveBuilds, [input.issue]: buildRecord };
        ledger.runtimeBuilderHead = {
          ...ledger.runtimeBuilderHead,
          [input.issue]: { planId: planRevision, head: input.headSha },
        };
        return { ok: true };
      });
    },

    recordReview(input: {
      issue: number;
      runId?: string;
      planRevision?: string;
      expectedHead: string;
      reportedCommit: string | null | undefined;
      approved: boolean;
      findings?: string | null;
      runner: RunnerRef;
    }): Promise<EvidenceVerdict> {
      const pinProblem = checkHeadPin(input.expectedHead, input.reportedCommit);
      if (pinProblem) return Promise.resolve({ ok: false, reason: pinProblem });
      return mutate((ledger) => {
        const verified = requireVerifiedBuild(ledger, input.issue, here, input.expectedHead, {
          runId: input.runId,
          planRevision: input.planRevision,
        });
        if (!verified.ok) return verified;
        if (verified.lead.agentId === input.runner.agentId) {
          return { ok: false, reason: "Reviewer must be a separate thread from Build." };
        }
        const bound = bindTrustedRunner(ledger, input.issue, here, input.runner, "reviewer");
        if (!bound.ok) return bound;
        (ledger.localVerdicts ??= {})[input.issue] = {
          sha: input.expectedHead,
          approved: input.approved,
          reviewer: bound.runner,
          findings: input.approved ? null : input.findings?.trim() || "Reviewer requested changes.",
          source: "local-runner",
        };
        (ledger.graphLiveReviewBindings ??= {})[input.issue] = {
          runId: verified.build.runId,
          planRevision: verified.build.planRevision,
          headSha: input.expectedHead,
          agentId: bound.runner.agentId,
        };
        return { ok: true };
      });
    },

    recordSecurityReview(input: {
      issue: number;
      runId?: string;
      planRevision?: string;
      expectedHead: string;
      reportedCommit: string | null | undefined;
      approved: boolean;
      sensitivePaths: readonly string[];
      findings: string;
      runner: RunnerRef;
    }): Promise<EvidenceVerdict> {
      const pinProblem = checkHeadPin(input.expectedHead, input.reportedCommit);
      if (pinProblem) return Promise.resolve({ ok: false, reason: pinProblem });
      const paths = [...new Set(input.sensitivePaths)].sort();
      if (!paths.length || !paths.every(isRepoRelativePath)) {
        return Promise.resolve({
          ok: false,
          reason: "Security review requires at least one valid sensitive file path.",
        });
      }
      return mutate((ledger) => {
        const verified = requireVerifiedBuild(ledger, input.issue, here, input.expectedHead, {
          runId: input.runId,
          planRevision: input.planRevision,
        });
        if (!verified.ok) return verified;
        const primaryReviewer = ledger.localVerdicts?.[input.issue]?.reviewer;
        if (verified.lead.agentId === input.runner.agentId) {
          return { ok: false, reason: "Security reviewer must be separate from Build." };
        }
        if (primaryReviewer && primaryReviewer.agentId === input.runner.agentId) {
          return {
            ok: false,
            reason: "Security reviewer must be separate from the primary reviewer.",
          };
        }
        const bound = bindTrustedRunner(ledger, input.issue, here, input.runner, "reviewer");
        if (!bound.ok) return bound;
        const reviewedAt = now().toISOString();
        const evidence: SecurityReviewEvidence = {
          kind: "security-review",
          issue: input.issue,
          sha: input.expectedHead,
          reviewer: bound.runner,
          source: "local-runner",
          approved: input.approved,
          sensitivePaths: paths,
          findings: input.findings.trim() || (input.approved ? "Approved." : "Changes needed."),
          reviewedAt,
        };
        (ledger.runtimeSecurityReviews ??= {})[input.issue] = {
          binding: { headSha: input.expectedHead, sensitivePaths: paths },
          evidence,
        };
        (ledger.graphLiveSecurityBindings ??= {})[input.issue] = {
          runId: verified.build.runId,
          planRevision: verified.build.planRevision,
          headSha: input.expectedHead,
          agentId: bound.runner.agentId,
        };
        return { ok: true };
      });
    },

    recordTestChangeReview(input: {
      issue: number;
      runId?: string;
      planRevision?: string;
      expectedHead: string;
      reportedCommit: string | null | undefined;
      approved: boolean;
      changedTests: readonly string[];
      findings: string;
      runner: RunnerRef;
    }): Promise<EvidenceVerdict> {
      const pinProblem = checkHeadPin(input.expectedHead, input.reportedCommit);
      if (pinProblem) return Promise.resolve({ ok: false, reason: pinProblem });
      const tests = [...new Set(input.changedTests)].sort();
      if (!tests.length || !tests.every(isRepoRelativePath)) {
        return Promise.resolve({
          ok: false,
          reason: "Test-change review requires at least one valid changed test path.",
        });
      }
      return mutate((ledger) => {
        const verified = requireVerifiedBuild(ledger, input.issue, here, input.expectedHead, {
          runId: input.runId,
          planRevision: input.planRevision,
        });
        if (!verified.ok) return verified;
        if (verified.lead.agentId === input.runner.agentId) {
          return { ok: false, reason: "Test-change reviewer must be separate from Build." };
        }
        const bound = bindTrustedRunner(ledger, input.issue, here, input.runner, "reviewer");
        if (!bound.ok) return bound;
        (ledger.graphLiveTestReviews ??= {})[input.issue] = {
          issue: input.issue,
          runId: verified.build.runId,
          planRevision: verified.build.planRevision,
          headSha: input.expectedHead,
          approved: input.approved,
          reviewer: bound.runner,
          changedTests: tests,
          findings: input.findings.trim() || (input.approved ? "Approved." : "Changes needed."),
          reviewedAt: now().toISOString(),
        };
        return { ok: true };
      });
    },

    recordAcceptance(input: {
      issue: number;
      runId?: string;
      planRevision?: string;
      expectedHead: string;
      reportedCommit: string | null | undefined;
      outcome: Acceptance["outcome"];
      improvements?: readonly string[];
      runner: RunnerRef;
    }): Promise<EvidenceVerdict> {
      const pinProblem = checkHeadPin(input.expectedHead, input.reportedCommit);
      if (pinProblem) return Promise.resolve({ ok: false, reason: pinProblem });
      return mutate((ledger) => {
        const verified = requireVerifiedBuild(ledger, input.issue, here, input.expectedHead, {
          runId: input.runId,
          planRevision: input.planRevision,
        });
        if (!verified.ok) return verified;
        const reviewer = ledger.localVerdicts?.[input.issue]?.reviewer;
        if (verified.lead.agentId === input.runner.agentId) {
          return { ok: false, reason: "Acceptance session must be separate from Build." };
        }
        if (reviewer && reviewer.agentId === input.runner.agentId) {
          return { ok: false, reason: "Acceptance session must be separate from Review." };
        }
        const bound = bindTrustedRunner(ledger, input.issue, here, input.runner, "foreman-op");
        if (!bound.ok) return bound;
        const entry: Acceptance = {
          sha: input.expectedHead,
          planRevision: verified.build.planRevision,
          outcome: input.outcome,
          improvements: [...(input.improvements ?? [])],
          session: bound.runner.agentId,
          source: "local-session",
          at: now().toISOString(),
        };
        const list = (ledger.acceptances[input.issue] ??= []);
        const last = list.at(-1);
        const isDuplicate =
          last?.sha === entry.sha &&
          last.planRevision === entry.planRevision &&
          last.outcome === entry.outcome &&
          last.session === entry.session;
        if (!isDuplicate) list.push(entry);
        (ledger.graphLiveAcceptanceBindings ??= {})[input.issue] = {
          runId: verified.build.runId,
          planRevision: verified.build.planRevision,
          headSha: input.expectedHead,
          agentId: bound.runner.agentId,
        };
        return { ok: true };
      });
    },
  };
}
export type FactoryEvidenceBridge = ReturnType<typeof createFactoryEvidenceBridge>;

export interface LedgerMergeEvidenceInput {
  ledger: GraphLiveLedger;
  issue: number;
  here: Installation;
  pull: PullFacts | null;
  merged?: { pull: PullFacts; mergeSha: string } | null;
  trust: AdmissionFacts["trust"];
  blocked: boolean;
  lease: Lease | null;
  ownerOnly: { checkedHeadSha: string | null; touched: readonly string[] };
  checksHeadSha: string | null;
  trustedThreadsOpen: number;
  sensitivePaths: readonly string[];
  changedTests: readonly string[];
  /** Optional explicit runId / planRevision pins; falls back to active ledger run / go. */
  expectedRunId?: string;
  expectedPlanRevision?: string;
  reviewAccountSelection?: ReviewAccountSelection;
  /** Explicit compatibility opt-in for standalone evidence fixtures without Clear to build. */
  allowUnreservedStandalone?: boolean;
}

function toMergePull(pull: PullFacts) {
  return {
    number: pull.number,
    headSha: pull.head,
    checks: pull.checks,
    branch: pull.branch,
    sameRepo: pull.sameRepo,
    targetsDefaultBranch: true,
  };
}

function securityEvidenceSatisfied(
  ledger: GraphLiveLedger,
  issue: number,
  here: Installation,
  build: LiveBuildEvidenceRecord,
  sensitivePaths: readonly string[],
  lead: RunnerRef,
  primaryReviewer: RunnerRef | null,
): boolean {
  if (!sensitivePaths.length) return true;
  const saved = ledger.runtimeSecurityReviews?.[issue];
  if (!saved || saved.binding.headSha !== build.headSha) return false;
  const { evidence } = saved;
  if (!matchesScope(ledger.graphLiveSecurityBindings?.[issue], build, evidence.reviewer.agentId)) {
    return false;
  }
  const runner = findBoundRunner(ledger, issue, here, evidence.reviewer.agentId, "reviewer");
  return (
    evidence.approved &&
    evidence.sha === build.headSha &&
    evidence.source === "local-runner" &&
    runner !== null &&
    runner.agentId !== lead.agentId &&
    runner.agentId !== primaryReviewer?.agentId &&
    samePathSet(evidence.sensitivePaths, sensitivePaths)
  );
}

function testReviewSatisfied(
  ledger: GraphLiveLedger,
  issue: number,
  here: Installation,
  build: LiveBuildEvidenceRecord,
  changedTests: readonly string[],
  lead: RunnerRef,
): boolean {
  if (!changedTests.length) return true;
  const saved = ledger.graphLiveTestReviews?.[issue];
  if (
    !saved ||
    saved.runId !== build.runId ||
    saved.planRevision !== build.planRevision ||
    saved.headSha !== build.headSha ||
    !saved.approved
  ) {
    return false;
  }
  const runner = findBoundRunner(ledger, issue, here, saved.reviewer.agentId, "reviewer");
  return (
    runner !== null &&
    runner.agentId !== lead.agentId &&
    samePathSet(saved.changedTests, changedTests)
  );
}

function resolveScopedVerdict(
  ledger: GraphLiveLedger,
  issue: number,
  here: Installation,
  build: LiveBuildEvidenceRecord,
) {
  const raw = ledger.localVerdicts?.[issue];
  if (!raw || raw.sha !== build.headSha) return { verdict: null, reviewer: null };
  if (!matchesScope(ledger.graphLiveReviewBindings?.[issue], build, raw.reviewer.agentId)) {
    return { verdict: null, reviewer: null };
  }
  const reviewer = findBoundRunner(ledger, issue, here, raw.reviewer.agentId, "reviewer");
  return { verdict: raw, reviewer };
}

function resolveScopedAcceptance(
  ledger: GraphLiveLedger,
  issue: number,
  here: Installation,
  build: LiveBuildEvidenceRecord,
) {
  const raw = ledger.acceptances[issue]?.at(-1);
  if (!raw || raw.sha !== build.headSha || raw.planRevision !== build.planRevision) {
    return { acceptance: null, acceptanceSession: null };
  }
  if (!matchesScope(ledger.graphLiveAcceptanceBindings?.[issue], build, raw.session)) {
    return { acceptance: null, acceptanceSession: null };
  }
  const acceptanceSession = findBoundRunner(ledger, issue, here, raw.session, "foreman-op");
  return { acceptance: raw, acceptanceSession };
}

function mergeBuildScope(input: LedgerMergeEvidenceInput): {
  runId?: string;
  planRevision?: string;
} {
  const { ledger, issue } = input;
  return {
    runId: input.expectedRunId ?? ledger.graphLiveRuns?.[issue]?.runId,
    planRevision:
      input.expectedPlanRevision?.trim() ??
      ledger.graphLiveGoReservations?.[issue]?.plan.revision?.trim() ??
      ledger.runtimeGo?.[issue]?.plan.revision?.trim(),
  };
}

/**
 * Constructs `MergeEvidence` for untouched `merge-gate.ts` strictly from persisted ledger
 * evidence bound to one verified Build `(issue, runId, planRevision, headSha)`. Any missing Build,
 * pending go reservation, or head/run/plan mismatch fails closed.
 */
export function buildMergeEvidenceFromLedger(input: LedgerMergeEvidenceInput): MergeEvidence {
  const { ledger, issue, here, pull, merged, sensitivePaths, changedTests } = input;
  if (merged) {
    return { kind: "merged", pull: toMergePull(merged.pull), mergeSha: merged.mergeSha };
  }
  if (!pull) return { kind: "unavailable", reason: "There is no open pull request." };
  const mergePull = toMergePull(pull);
  if (!pull.changes) return { kind: "queued", pull: mergePull };

  const goProblem = goReservationProblem(ledger, issue, {
    allowUnreservedStandalone: input.allowUnreservedStandalone,
    expectedPlanRevision: input.expectedPlanRevision,
  });
  if (goProblem) return { kind: "unavailable", reason: goProblem };

  const verified = requireVerifiedBuild(ledger, issue, here, pull.head, mergeBuildScope(input));
  if (!verified.ok) return { kind: "unavailable", reason: verified.reason };
  const { build, lead } = verified;

  const { verdict, reviewer } = resolveScopedVerdict(ledger, issue, here, build);
  if (!securityEvidenceSatisfied(ledger, issue, here, build, sensitivePaths, lead, reviewer)) {
    return {
      kind: "unavailable",
      reason: "Get security review approval for the sensitive files on the current head.",
    };
  }
  if (!testReviewSatisfied(ledger, issue, here, build, changedTests, lead)) {
    return {
      kind: "unavailable",
      reason: "Get test-change review approval for the changed tests on the current head.",
    };
  }

  const { acceptance, acceptanceSession } = resolveScopedAcceptance(ledger, issue, here, build);
  const openEvidence: MergeEvidence = {
    kind: "open",
    pull: mergePull,
    trust: input.trust,
    blocked: input.blocked,
    lease: input.lease,
    ownerOnly: input.ownerOnly,
    checksHeadSha: input.checksHeadSha,
    trustedThreadsOpen: input.trustedThreadsOpen,
    mergeable: pull.mergeable,
    lead,
    reviewer,
    verdict,
    acceptance,
    acceptanceSession,
  };
  if (input.reviewAccountSelection) {
    openEvidence.reviewAccountSelection = input.reviewAccountSelection;
  }
  return openEvidence;
}
