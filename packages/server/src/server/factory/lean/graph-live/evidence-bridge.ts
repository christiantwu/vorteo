import { createHash } from "node:crypto";
import type { ReviewAccountSelection } from "../accounts.js";
import type { MergeEvidence } from "../merge-gate.js";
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
 * Every check fails closed on missing actors, mismatched commit SHAs, or missing reviews.
 */

const FULL_COMMIT = /^[0-9a-f]{40}$/u;
type Plan = NonNullable<AdmissionFacts["plan"]>;

export interface TestChangeReviewRecord {
  issue: number;
  headSha: string;
  approved: boolean;
  reviewer: RunnerRef;
  changedTests: string[];
  findings: string;
  reviewedAt: string;
}

export interface LiveBuildThreadRecord {
  issue: number;
  runId: string;
  agentId: string;
  providerType: string | null;
  account: string | null;
  accountDefinition: string | null;
  openedAt: string;
  attempt: number;
}

export interface LiveIssueRunRecord {
  issue: number;
  runId: string;
  graph: { id: string; version: number };
  startedAt: string;
  pausedByFactory: boolean;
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
  graphLiveTestReviews?: Record<string, TestChangeReviewRecord>;
  graphLiveBuildThreads?: Record<string, LiveBuildThreadRecord>;
  graphLiveRuns?: Record<string, LiveIssueRunRecord>;
}

export type EvidenceVerdict = { ok: true } | { ok: false; reason: string };

export interface EvidenceBridgeOptions {
  projectId: string;
  here: Installation;
  state: LeanStateStore;
  now(): Date;
}

function isRepoRelativePath(value: string): boolean {
  if (!value || value.startsWith("/") || value.includes("\0") || /[\r\n]/u.test(value)) {
    return false;
  }
  return value
    .split("/")
    .every((part) => part && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
}

function samePathSet(left: readonly string[], right: readonly string[]): boolean {
  const a = [...new Set(left)].sort();
  const b = [...new Set(right)].sort();
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

function bindRunner(
  ledger: GraphLiveLedger,
  issue: number,
  here: Installation,
  runner: RunnerRef,
  role: RunnerRole,
): RunnerRef {
  const existing = ledger.runners[runner.agentId];
  const bound: RunnerRef = {
    ...runner,
    role,
    installation: here,
    serverId: null,
    openedAt: existing?.openedAt ?? runner.openedAt,
    attempt: existing?.attempt ?? runner.attempt,
  };
  ledger.runners[runner.agentId] = {
    ...bound,
    issue,
    closedAt: null,
    closeReason: null,
  };
  return bound;
}

function activeLeadOf(ledger: GraphLiveLedger, issue: number): RunnerRef | null {
  const tracked = ledger.graphLiveBuildThreads?.[issue];
  if (tracked) {
    const found = ledger.runners[tracked.agentId];
    if (found && found.issue === issue && found.role === "lead") return found;
  }
  const lead = Object.values(ledger.runners).findLast(
    (item) => item.issue === issue && item.role === "lead",
  );
  return lead ?? null;
}

function checkHeadPin(
  expectedHead: string,
  reportedCommit: string | null | undefined,
): string | null {
  if (!FULL_COMMIT.test(expectedHead)) {
    return "A verified 40-character commit id is required to record review or acceptance evidence.";
  }
  if (reportedCommit && reportedCommit !== expectedHead) {
    return `Step reported commit ${reportedCommit}, which does not match reviewed head ${expectedHead}.`;
  }
  return null;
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
      runner?: RunnerRef;
    }): Promise<EvidenceVerdict> {
      const uniqueFiles = [...new Set(input.files.map((file) => file.trim()).filter(Boolean))];
      if (!uniqueFiles.length || !uniqueFiles.every(isRepoRelativePath)) {
        return Promise.resolve({
          ok: false,
          reason: "Plan must list at least one valid repository-relative file path.",
        });
      }
      return mutate((ledger) => {
        const postedAt = now().toISOString();
        const revision =
          input.revision ??
          createHash("sha256")
            .update(JSON.stringify([input.issue, uniqueFiles.toSorted(), postedAt]))
            .digest("hex");
        const plan: Plan = {
          revision,
          files: uniqueFiles,
          heavy: input.heavy === true,
          postedAt,
        };
        if (input.runner) bindRunner(ledger, input.issue, here, input.runner, "lead");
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
      runId: string;
      headSha: string;
      runner: RunnerRef;
      planRevision?: string;
    }): Promise<EvidenceVerdict> {
      if (!FULL_COMMIT.test(input.headSha)) {
        return Promise.resolve({
          ok: false,
          reason: `Build must report a 40-character commit id, got "${input.headSha}".`,
        });
      }
      if (!input.runner.agentId) {
        return Promise.resolve({ ok: false, reason: "Build runner agentId is required." });
      }
      return mutate((ledger) => {
        const previous = ledger.graphLiveBuildThreads?.[input.issue];
        const attempt =
          previous && previous.agentId !== input.runner.agentId
            ? previous.attempt + 1
            : (previous?.attempt ?? input.runner.attempt);
        const bound = bindRunner(ledger, input.issue, here, { ...input.runner, attempt }, "lead");
        (ledger.graphLiveBuildThreads ??= {})[input.issue] = {
          issue: input.issue,
          runId: input.runId,
          agentId: bound.agentId,
          providerType: bound.providerType,
          account: bound.account,
          accountDefinition: bound.accountDefinition,
          openedAt: bound.openedAt,
          attempt: bound.attempt,
        };
        const planId =
          input.planRevision ??
          ledger.runtimeGo?.[input.issue]?.plan.revision ??
          ledger.graphLivePlans?.[input.issue]?.revision ??
          "plan";
        (ledger.runtimeBuilderHead ??= {})[input.issue] = { planId, head: input.headSha };
        return { ok: true };
      });
    },

    recordReview(input: {
      issue: number;
      expectedHead: string;
      reportedCommit?: string | null;
      approved: boolean;
      findings?: string | null;
      runner: RunnerRef;
    }): Promise<EvidenceVerdict> {
      const pinProblem = checkHeadPin(input.expectedHead, input.reportedCommit);
      if (pinProblem) return Promise.resolve({ ok: false, reason: pinProblem });
      return mutate((ledger) => {
        const lead = activeLeadOf(ledger, input.issue);
        if (lead && lead.agentId === input.runner.agentId) {
          return { ok: false, reason: "Reviewer must be a separate thread from Build." };
        }
        const bound = bindRunner(ledger, input.issue, here, input.runner, "reviewer");
        (ledger.localVerdicts ??= {})[input.issue] = {
          sha: input.expectedHead,
          approved: input.approved,
          reviewer: bound,
          findings: input.approved ? null : input.findings?.trim() || "Reviewer requested changes.",
          source: "local-runner",
        };
        return { ok: true };
      });
    },

    recordSecurityReview(input: {
      issue: number;
      expectedHead: string;
      reportedCommit?: string | null;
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
        const lead = activeLeadOf(ledger, input.issue);
        const primaryReviewer = ledger.localVerdicts?.[input.issue]?.reviewer;
        if (lead && lead.agentId === input.runner.agentId) {
          return { ok: false, reason: "Security reviewer must be separate from Build." };
        }
        if (primaryReviewer && primaryReviewer.agentId === input.runner.agentId) {
          return {
            ok: false,
            reason: "Security reviewer must be separate from the primary reviewer.",
          };
        }
        const bound = bindRunner(ledger, input.issue, here, input.runner, "reviewer");
        const reviewedAt = now().toISOString();
        const evidence: SecurityReviewEvidence = {
          kind: "security-review",
          issue: input.issue,
          sha: input.expectedHead,
          reviewer: bound,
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
        return { ok: true };
      });
    },

    recordTestChangeReview(input: {
      issue: number;
      expectedHead: string;
      reportedCommit?: string | null;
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
        const lead = activeLeadOf(ledger, input.issue);
        if (lead && lead.agentId === input.runner.agentId) {
          return { ok: false, reason: "Test-change reviewer must be separate from Build." };
        }
        const bound = bindRunner(ledger, input.issue, here, input.runner, "reviewer");
        (ledger.graphLiveTestReviews ??= {})[input.issue] = {
          issue: input.issue,
          headSha: input.expectedHead,
          approved: input.approved,
          reviewer: bound,
          changedTests: tests,
          findings: input.findings.trim() || (input.approved ? "Approved." : "Changes needed."),
          reviewedAt: now().toISOString(),
        };
        return { ok: true };
      });
    },

    recordAcceptance(input: {
      issue: number;
      expectedHead: string;
      reportedCommit?: string | null;
      outcome: Acceptance["outcome"];
      improvements?: readonly string[];
      runner: RunnerRef;
      planRevision?: string;
    }): Promise<EvidenceVerdict> {
      const pinProblem = checkHeadPin(input.expectedHead, input.reportedCommit);
      if (pinProblem) return Promise.resolve({ ok: false, reason: pinProblem });
      return mutate((ledger) => {
        const lead = activeLeadOf(ledger, input.issue);
        const reviewer = ledger.localVerdicts?.[input.issue]?.reviewer;
        if (lead && lead.agentId === input.runner.agentId) {
          return { ok: false, reason: "Acceptance session must be separate from Build." };
        }
        if (reviewer && reviewer.agentId === input.runner.agentId) {
          return { ok: false, reason: "Acceptance session must be separate from Review." };
        }
        const bound = bindRunner(ledger, input.issue, here, input.runner, "foreman-op");
        const entry: Acceptance = {
          sha: input.expectedHead,
          ...(input.planRevision ? { planRevision: input.planRevision } : {}),
          outcome: input.outcome,
          improvements: [...(input.improvements ?? [])],
          session: bound.agentId,
          source: "local-session",
          at: now().toISOString(),
        };
        const list = (ledger.acceptances[input.issue] ??= []);
        const last = list.at(-1);
        const isDuplicate =
          last?.sha === entry.sha &&
          last.outcome === entry.outcome &&
          last.session === entry.session;
        if (!isDuplicate) list.push(entry);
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
  reviewAccountSelection?: ReviewAccountSelection;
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
  headSha: string,
  sensitivePaths: readonly string[],
  lead: RunnerRef | null,
  primaryReviewer: RunnerRef | null,
): boolean {
  if (!sensitivePaths.length) return true;
  const saved = ledger.runtimeSecurityReviews?.[issue];
  if (!saved || saved.binding.headSha !== headSha) return false;
  const { evidence } = saved;
  const runner = ledger.runners[evidence.reviewer.agentId];
  return (
    evidence.approved &&
    evidence.sha === headSha &&
    evidence.source === "local-runner" &&
    runner?.issue === issue &&
    runner.role === "reviewer" &&
    runner.agentId !== lead?.agentId &&
    runner.agentId !== primaryReviewer?.agentId &&
    samePathSet(evidence.sensitivePaths, sensitivePaths)
  );
}

function testReviewSatisfied(
  ledger: GraphLiveLedger,
  issue: number,
  headSha: string,
  changedTests: readonly string[],
  lead: RunnerRef | null,
): boolean {
  if (!changedTests.length) return true;
  const saved = ledger.graphLiveTestReviews?.[issue];
  if (!saved || saved.headSha !== headSha || !saved.approved) return false;
  const runner = ledger.runners[saved.reviewer.agentId];
  return (
    runner?.issue === issue &&
    runner.role === "reviewer" &&
    runner.agentId !== lead?.agentId &&
    samePathSet(saved.changedTests, changedTests)
  );
}

function findBoundRunner(
  ledger: GraphLiveLedger,
  issue: number,
  agentId: string | undefined,
  role: RunnerRole,
): RunnerRef | null {
  if (!agentId) return null;
  const candidate = ledger.runners[agentId];
  return candidate && candidate.issue === issue && candidate.role === role ? candidate : null;
}

/**
 * Constructs `MergeEvidence` for untouched `merge-gate.ts` strictly from persisted ledger
 * evidence. Any missing or head-mismatched review, security review, test-change review, or
 * acceptance fails closed.
 */
export function buildMergeEvidenceFromLedger(input: LedgerMergeEvidenceInput): MergeEvidence {
  const { ledger, issue, pull, merged, sensitivePaths, changedTests } = input;
  if (merged) {
    return { kind: "merged", pull: toMergePull(merged.pull), mergeSha: merged.mergeSha };
  }
  if (!pull) return { kind: "unavailable", reason: "There is no open pull request." };
  const mergePull = toMergePull(pull);
  if (!pull.changes) return { kind: "queued", pull: mergePull };

  const headSha = pull.head;
  const lead = activeLeadOf(ledger, issue);
  const rawVerdict = ledger.localVerdicts?.[issue];
  const verdict = rawVerdict?.sha === headSha ? rawVerdict : null;
  const reviewer = findBoundRunner(ledger, issue, verdict?.reviewer.agentId, "reviewer");

  if (!securityEvidenceSatisfied(ledger, issue, headSha, sensitivePaths, lead, reviewer)) {
    return {
      kind: "unavailable",
      reason: "Get security review approval for the sensitive files on the current head.",
    };
  }
  if (!testReviewSatisfied(ledger, issue, headSha, changedTests, lead)) {
    return {
      kind: "unavailable",
      reason: "Get test-change review approval for the changed tests on the current head.",
    };
  }

  const rawAcceptance = ledger.acceptances[issue]?.at(-1);
  const acceptance = rawAcceptance?.sha === headSha ? rawAcceptance : null;
  const acceptanceSession = findBoundRunner(ledger, issue, acceptance?.session, "foreman-op");

  return {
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
    ...(input.reviewAccountSelection
      ? { reviewAccountSelection: input.reviewAccountSelection }
      : {}),
  };
}
