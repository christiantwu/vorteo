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
 * Serializes the final "Clear to build" check and Factory `runtimeGo` write into one atomic turn
 * on this Host, so two concurrent issues whose plans touch the same file can never both enter
 * Build.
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
  /** Optional external mirror callback invoked after `runtimeGo` is durably persisted. */
  afterGoWritten?: (issue: number, plan: Plan) => Promise<void>;
}

function checkLeaseHeld(
  ledger: GraphLiveLedger,
  issue: number,
  here: Installation,
  nowMs: number,
): Failed | null {
  const lease = ledger.leases[issue];
  if (
    !lease ||
    lease.released ||
    lease.installation !== here ||
    Date.parse(lease.expiresAt) <= nowMs
  ) {
    return failed("This Host no longer holds a live lease on the issue.");
  }
  return null;
}

function checkExistingGo(
  ledger: GraphLiveLedger,
  issue: number,
  plan: Plan,
): "same" | Failed | null {
  const existing = ledger.runtimeGo?.[issue];
  if (!existing) return null;
  const sameRevision =
    (existing.plan.revision ?? null) === (plan.revision ?? null) &&
    sameFiles(existing.plan.files, plan.files);
  if (sameRevision) return "same";
  return failed("Factory already recorded go for a different plan on this issue.");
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
        (rawLedger): "written" | "same" | Waiting | Failed => {
          const ledger = rawLedger as GraphLiveLedger;
          const currentNow = now();
          const leaseProblem = checkLeaseHeld(ledger, issue, here, currentNow.getTime());
          if (leaseProblem) return leaseProblem;
          if (isOnHold(ledger, issue, currentNow)) {
            return waiting("The issue is on hold in Factory, or a question about it is open.");
          }
          const existing = checkExistingGo(ledger, issue, plan);
          if (existing === "same") return "same";
          if (existing) return existing;
          if (needsApproval && !isDeepStrictEqual(ledger.runtimePlanApproval?.[issue], plan)) {
            return failed(
              "This plan has to be judged before it is built, and nobody has approved it.",
            );
          }
          const overlap = findOverlappingIssue(ledger, issue, here, plan, admissions);
          if (overlap !== null) {
            return waiting(`Issue #${overlap} is being built and changes some of the same files.`);
          }
          (ledger.runtimeGo ??= {})[issue] = {
            plan: structuredClone(plan),
            at: currentNow.toISOString(),
          };
          return "written";
        },
      );

      if (verdict === "written") {
        await afterGoWritten?.(issue, plan);
        return null;
      }
      return verdict === "same" ? null : verdict;
    });
}
