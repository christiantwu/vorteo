import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { isOnHold } from "../issue-judgment.js";
import { overlappingBuild, planNeedsJudgment, sameFiles } from "../plan-rules.js";
import { protectedChanges } from "../protected-paths.js";
import type { AdmissionFacts, Installation, LeanStateStore } from "../types.js";
import type { GraphLiveLedger } from "./evidence-bridge.js";
import {
  failed,
  named,
  waiting,
  type FactoryActionPorts,
  type Failed,
  type Waiting,
} from "./ports.js";

/**
 * Serializes the final "Clear to build" check and Factory `runtimeGo` reservation into one atomic
 * turn on this Host, with distinguishable `pending` vs `committed` token-bound reservations so
 * settlement after `afterGoWritten` re-verifies the exact token, lease, hold, approval, and fresh
 * overlap before committing.
 */

type Plan = NonNullable<AdmissionFacts["plan"]>;

export interface AtomicClearToBuildOptions {
  projectId: string;
  here: Installation;
  state: LeanStateStore;
  now(): Date;
  readPolicy: FactoryActionPorts["readPolicy"];
  /** Optional fresh issue admission snapshot (for checking external `go` entries and labels). */
  readAdmissions?: (issue: number) => Promise<readonly AdmissionFacts[]>;
  /** Optional external mirror callback invoked after `runtimeGo` is reserved as `pending`. */
  afterGoWritten?: (issue: number, plan: Plan) => Promise<void>;
}

function samePlanIdentity(left: Plan, right: Plan): boolean {
  return (left.revision ?? null) === (right.revision ?? null) && sameFiles(left.files, right.files);
}

function checkLeaseHeld(
  ledger: GraphLiveLedger,
  issue: number,
  here: Installation,
  nowMs: number,
): Failed | null {
  const lease = ledger.leases[issue];
  if (!lease || lease.released || lease.installation !== here) {
    return failed("This Host no longer holds a live lease on the issue.");
  }
  const expiresAtMs = Date.parse(lease.expiresAt);
  if (!Number.isFinite(nowMs) || !Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) {
    return failed("This Host no longer holds a live lease on the issue.");
  }
  return null;
}

function runtimeGoMatchesReservation(
  ledger: GraphLiveLedger,
  issue: number,
  reservation: { plan: Plan; at: string },
): boolean {
  const go = ledger.runtimeGo?.[issue];
  return Boolean(go && go.at === reservation.at && samePlanIdentity(go.plan, reservation.plan));
}

function clearPendingReservation(ledger: GraphLiveLedger, issue: number, token?: string): void {
  const current = ledger.graphLiveGoReservations?.[issue];
  if (current?.status !== "pending") return;
  if (token !== undefined && current.token !== token) return;
  delete ledger.graphLiveGoReservations?.[issue];
  if (ledger.runtimeGo && runtimeGoMatchesReservation(ledger, issue, current)) {
    delete ledger.runtimeGo[issue];
  }
}

function classifyExistingGo(
  ledger: GraphLiveLedger,
  issue: number,
  plan: Plan,
  hasExternalMirror: boolean,
): "committed" | "pending" | Failed | null {
  const existing = ledger.runtimeGo?.[issue];
  const reservation = ledger.graphLiveGoReservations?.[issue];
  if (!existing && !reservation) return null;
  const savedPlan = existing?.plan ?? reservation?.plan;
  if (!savedPlan || !samePlanIdentity(savedPlan, plan)) {
    return failed("Factory already recorded go for a different plan on this issue.");
  }
  if (reservation?.status === "pending") return "pending";
  if (reservation?.status === "committed") {
    if (!runtimeGoMatchesReservation(ledger, issue, reservation)) {
      return failed("Factory go record does not match the committed Clear to build reservation.");
    }
    return "committed";
  }
  return hasExternalMirror ? "pending" : "committed";
}

function findOverlappingIssue(
  ledger: GraphLiveLedger,
  issue: number,
  here: Installation,
  plan: Plan,
  admissions: readonly AdmissionFacts[],
): number | null {
  const local = overlappingBuild(ledger, { issue, here, files: plan.files })?.issue;
  if (local !== undefined) return local;
  const remote = admissions.find(
    (other) => other.number !== issue && other.go?.files.some((file) => plan.files.includes(file)),
  );
  return remote?.number ?? null;
}

function checkBuildPreconditions(
  ledger: GraphLiveLedger,
  input: {
    issue: number;
    here: Installation;
    now: Date;
    plan: Plan;
    needsApproval: boolean;
    admissions: readonly AdmissionFacts[];
  },
): Waiting | Failed | null {
  const { issue, here, now, plan, needsApproval, admissions } = input;
  const leaseProblem = checkLeaseHeld(ledger, issue, here, now.getTime());
  if (leaseProblem) return leaseProblem;
  if (isOnHold(ledger, issue, now)) {
    return waiting("The issue is on hold in Factory, or a question about it is open.");
  }
  if (needsApproval && !isDeepStrictEqual(ledger.runtimePlanApproval?.[issue], plan)) {
    return failed("This plan has to be judged before it is built, and nobody has approved it.");
  }
  const overlap = findOverlappingIssue(ledger, issue, here, plan, admissions);
  if (overlap !== null) {
    return waiting(`Issue #${overlap} is being built and changes some of the same files.`);
  }
  return null;
}

export function createAtomicClearToBuild({
  projectId,
  here,
  state,
  now,
  readPolicy,
  readAdmissions,
  afterGoWritten,
}: AtomicClearToBuildOptions): NonNullable<FactoryActionPorts["commitClearToBuildGo"]> {
  let turn: Promise<void> = Promise.resolve();

  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = turn.then(work);
    turn = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async function readSnapshot(issue: number, plan: Plan, passedLabels: readonly string[]) {
    const [policy, admissions] = await Promise.all([
      readPolicy(),
      readAdmissions ? readAdmissions(issue) : Promise.resolve([] as AdmissionFacts[]),
    ]);
    const denied = protectedChanges(plan.files, policy.recipeFiles);
    const admissionLabels = admissions.find((entry) => entry.number === issue)?.labels ?? [];
    const labels = [...new Set([...passedLabels, ...admissionLabels])];
    const needsApproval = planNeedsJudgment({
      labels,
      files: plan.files,
      sensitivePaths: policy.sensitivePaths,
    });
    return { denied, admissions, needsApproval };
  }

  return ({ issue, plan, labels: passedLabels = [] }) =>
    inTurn(async (): Promise<Waiting | Failed | null> => {
      const initial = await readSnapshot(issue, plan, passedLabels);
      if (initial.denied.length) {
        return failed(
          `The plan changes files only the owner may change: ${named(initial.denied)}.`,
        );
      }

      const token = randomUUID();
      const verdict = await state.mutate(
        projectId,
        (
          rawLedger,
        ): { kind: "reserved"; at: string; token: string } | "committed" | Waiting | Failed => {
          const ledger = rawLedger as GraphLiveLedger;
          const currentNow = now();
          const leaseProblem = checkLeaseHeld(ledger, issue, here, currentNow.getTime());
          if (leaseProblem) {
            clearPendingReservation(ledger, issue);
            return leaseProblem;
          }
          if (isOnHold(ledger, issue, currentNow)) {
            clearPendingReservation(ledger, issue);
            return waiting("The issue is on hold in Factory, or a question about it is open.");
          }
          const existing = classifyExistingGo(ledger, issue, plan, Boolean(afterGoWritten));
          if (existing === "committed") return "committed";
          if (existing && existing !== "pending") return existing;

          const blocked = checkBuildPreconditions(ledger, {
            issue,
            here,
            now: currentNow,
            plan,
            needsApproval: initial.needsApproval,
            admissions: initial.admissions,
          });
          if (blocked) {
            clearPendingReservation(ledger, issue);
            return blocked;
          }
          const at = currentNow.toISOString();
          (ledger.runtimeGo ??= {})[issue] = { plan: structuredClone(plan), at };
          (ledger.graphLiveGoReservations ??= {})[issue] = {
            plan: structuredClone(plan),
            status: afterGoWritten ? "pending" : "committed",
            at,
            token,
          };
          return afterGoWritten ? { kind: "reserved", at, token } : "committed";
        },
      );

      if (verdict === "committed") return null;
      if (verdict.kind !== "reserved") return verdict;

      await afterGoWritten?.(issue, plan);

      const settlement = await readSnapshot(issue, plan, passedLabels);
      if (settlement.denied.length) {
        await state.mutate(projectId, (rawLedger) => {
          clearPendingReservation(rawLedger as GraphLiveLedger, issue, verdict.token);
        });
        return failed(
          `The plan changes files only the owner may change: ${named(settlement.denied)}.`,
        );
      }

      return state.mutate(projectId, (rawLedger): Waiting | Failed | null => {
        const ledger = rawLedger as GraphLiveLedger;
        const reservations = ledger.graphLiveGoReservations;
        const current = reservations?.[issue];
        if (
          !reservations ||
          current?.status !== "pending" ||
          current.token !== verdict.token ||
          current.at !== verdict.at ||
          !samePlanIdentity(current.plan, plan)
        ) {
          return failed("Clear to build reservation changed before settlement.");
        }
        if (!runtimeGoMatchesReservation(ledger, issue, current)) {
          delete reservations[issue];
          return failed("Clear to build go record changed or disappeared before settlement.");
        }
        const blocked = checkBuildPreconditions(ledger, {
          issue,
          here,
          now: now(),
          plan,
          needsApproval: settlement.needsApproval,
          admissions: settlement.admissions,
        });
        if (blocked) {
          clearPendingReservation(ledger, issue, verdict.token);
          return blocked;
        }
        reservations[issue] = {
          plan: current.plan,
          status: "committed",
          at: verdict.at,
          token: verdict.token,
        };
        return null;
      });
    });
}
