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
 * turn on this Host, with distinguishable `pending` vs `committed` state so an interrupted external
 * mirror callback (`afterGoWritten`) repeats approval and overlap checks before confirming.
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

function clearPendingReservation(ledger: GraphLiveLedger, issue: number): void {
  if (ledger.graphLiveGoReservations?.[issue]?.status !== "pending") return;
  delete ledger.graphLiveGoReservations[issue];
  if (ledger.runtimeGo) delete ledger.runtimeGo[issue];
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
  if (reservation?.status === "committed") return "committed";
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

  return ({ issue, plan, labels: passedLabels = [] }) =>
    inTurn(async (): Promise<Waiting | Failed | null> => {
      const [policy, admissions] = await Promise.all([
        readPolicy(),
        readAdmissions ? readAdmissions(issue) : Promise.resolve([] as AdmissionFacts[]),
      ]);
      const denied = protectedChanges(plan.files, policy.recipeFiles);
      if (denied.length) {
        return failed(`The plan changes files only the owner may change: ${named(denied)}.`);
      }
      const admissionLabels = admissions.find((entry) => entry.number === issue)?.labels ?? [];
      const labels = [...new Set([...passedLabels, ...admissionLabels])];
      const needsApproval = planNeedsJudgment({
        labels,
        files: plan.files,
        sensitivePaths: policy.sensitivePaths,
      });

      const verdict = await state.mutate(
        projectId,
        (rawLedger): { kind: "reserved"; at: string } | "committed" | Waiting | Failed => {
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
          if (needsApproval && !isDeepStrictEqual(ledger.runtimePlanApproval?.[issue], plan)) {
            clearPendingReservation(ledger, issue);
            return failed(
              "This plan has to be judged before it is built, and nobody has approved it.",
            );
          }
          const overlap = findOverlappingIssue(ledger, issue, here, plan, admissions);
          if (overlap !== null) {
            clearPendingReservation(ledger, issue);
            return waiting(`Issue #${overlap} is being built and changes some of the same files.`);
          }
          const at = currentNow.toISOString();
          const snapshot = structuredClone(plan);
          (ledger.runtimeGo ??= {})[issue] = { plan: snapshot, at };
          (ledger.graphLiveGoReservations ??= {})[issue] = {
            plan: structuredClone(plan),
            status: afterGoWritten ? "pending" : "committed",
            at,
          };
          return afterGoWritten ? { kind: "reserved", at } : "committed";
        },
      );

      if (verdict === "committed") return null;
      if (verdict.kind !== "reserved") return verdict;

      await afterGoWritten?.(issue, plan);
      await state.mutate(projectId, (rawLedger) => {
        const ledger = rawLedger as GraphLiveLedger;
        const reservations = ledger.graphLiveGoReservations;
        const current = reservations?.[issue];
        if (reservations && current?.status === "pending" && samePlanIdentity(current.plan, plan)) {
          reservations[issue] = {
            plan: current.plan,
            status: "committed",
            at: verdict.at,
          };
        }
      });
      return null;
    });
}
