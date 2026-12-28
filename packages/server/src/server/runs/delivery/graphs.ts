import type { GraphItem, GraphStep, SavedGraph, StepDoer } from "../graph/schema.js";

/**
 * Staged Vorteo delivery graphs (Milestone 7):
 * - Stage 1: Builds as borrowed judge performs preparation, validation, merge, and install unchanged.
 * - Stage 2: Engine owns GitHub waits (required checks pinned to `@{head}`, PR merge on `#{pr}`)
 *            with Builds as borrowed judge for preparation, repair, merge, and install.
 * - Stage 3: Engine owns waits plus the built-in `merge` action (via Lean's untouched merge gate);
 *            Builds handles preparation, repair, and installation.
 * - Stage 4: Engine owns waits, `merge`, and the tracked `delivery-install-request` action;
 *            Builds handles preparation, repair, and post-install verification.
 *
 * Stages 1 and 2 require zero built-in actions and run on the existing graph engine today.
 * Stages 3 and 4 require the delivery action doer (`createDeliveryActions`), kept disconnected
 * from `openGraphRuns` / `bootstrap.ts` until earlier stages qualify on real deliveries.
 */

export const VORTEO_DELIVERY_GRAPH_ID = "vorteo-delivery";
export const DELIVERY_MERGE_ACTION = "merge";
export const DELIVERY_INSTALL_ACTION = "delivery-install-request";
export const DELIVERY_ACTIONS = [DELIVERY_MERGE_ACTION, DELIVERY_INSTALL_ACTION] as const;
export type DeliveryAction = (typeof DELIVERY_ACTIONS)[number];
export type DeliveryStage = 1 | 2 | 3 | 4;

/** Matches the required status checks in `.github/rulesets/main.json`. */
export const DEFAULT_DELIVERY_REQUIRED_CHECKS = [
  "changes",
  "format",
  "lint",
  "typecheck",
  "scan",
] as const;

export const DELIVERY_STEP_NAMES = {
  prepareStage1: "Prepare and validate",
  deliverStage1: "Deliver and report",
  preparePr: "Prepare and open PR",
  waitChecks: "Wait for required checks",
  mergeAndInstall: "Merge and install",
  waitMerged: "Wait for PR merged",
  mergeAction: "Merge",
  installAndVerify: "Install and verify",
  installAction: "Request installation",
  verifyDelivery: "Verify delivery",
} as const;

export interface DeliveryGraphOptions {
  /** Thread ID of the borrowed Vorteo :: Builds coordinator acting as judge. */
  buildsAgentId: string;
  stage: DeliveryStage;
  /** Required GitHub check names (typically from `.github/rulesets/main.json`). */
  requiredChecks?: readonly string[];
  graphId?: string;
  version?: number;
  tryLimit?: number;
  checkWaitMinutes?: number;
  mergeWaitMinutes?: number;
}

export function actionsRequiredForStage(stage: DeliveryStage): readonly DeliveryAction[] {
  if (stage === 1 || stage === 2) return [];
  if (stage === 3) return [DELIVERY_MERGE_ACTION];
  return DELIVERY_ACTIONS;
}

function step(name: string, doer: StepDoer, rest: Partial<GraphStep> = {}): GraphStep {
  return {
    kind: "step",
    name,
    brief: "",
    doer,
    outcomes: [],
    again: [],
    timeLimitMinutes: null,
    gives: [],
    ...rest,
  };
}

function chooseBlockedOrContinue(continueOutcome: string): GraphItem {
  return {
    kind: "choose",
    paths: [
      { outcome: continueOutcome, items: [] },
      { outcome: "blocked", items: [{ kind: "end", name: "Blocked" }] },
    ],
  };
}

function normalizeRequiredChecks(checks: readonly string[] | undefined): string[] {
  const source = checks && checks.length > 0 ? checks : DEFAULT_DELIVERY_REQUIRED_CHECKS;
  const cleaned = [...new Set(source.map((entry) => entry.trim()).filter(Boolean))];
  if (cleaned.length === 0) {
    throw new Error("At least one required check name is needed for delivery stages 2-4.");
  }
  for (const name of cleaned) {
    if (name.includes("\n") || name.includes("\r") || name.startsWith("@")) {
      throw new Error(`Invalid required check name "${name}".`);
    }
  }
  return cleaned;
}

function stage1Items(builds: StepDoer): GraphItem[] {
  return [
    step(DELIVERY_STEP_NAMES.prepareStage1, builds, {
      brief:
        "Inspect the handed-off branch, validate changes and checks, and open or update its pull request. Finish with outcome 'ready' and values branch, head (40-char commit SHA), and pr (number), or 'blocked' if delivery cannot proceed.",
      outcomes: ["ready", "blocked"],
      gives: ["branch", "head", "pr"],
    }),
    chooseBlockedOrContinue("ready"),
    step(DELIVERY_STEP_NAMES.deliverStage1, builds, {
      brief:
        "Complete the authorized delivery through the tracked workflow and merge to main with a merge commit. Finish with outcome 'delivered' and values merge_commit, installed_commit, and served_interface, or 'blocked' if delivery cannot complete.",
      outcomes: ["delivered", "blocked"],
      gives: ["merge_commit", "installed_commit", "served_interface"],
    }),
    chooseBlockedOrContinue("delivered"),
  ];
}

function prepareAndWaitItems(
  builds: StepDoer,
  checksTarget: string,
  checkWaitMinutes: number,
): GraphItem[] {
  return [
    step(DELIVERY_STEP_NAMES.preparePr, builds, {
      brief:
        "Prepare or repair the delivery branch, push cleanly, and open or update its pull request. Finish with outcome 'ready' and values branch, head (40-char commit SHA), and pr (number), or 'blocked' if delivery cannot proceed.",
      outcomes: ["ready", "blocked"],
      gives: ["branch", "head", "pr"],
    }),
    chooseBlockedOrContinue("ready"),
    step(
      DELIVERY_STEP_NAMES.waitChecks,
      {
        by: "command",
        command: { kind: "wait", signal: "named-checks", target: checksTarget },
        retries: 0,
      },
      {
        again: ["failed"],
        timeLimitMinutes: checkWaitMinutes,
      },
    ),
  ];
}

export function buildVorteoDeliveryGraph(options: DeliveryGraphOptions): SavedGraph {
  const buildsAgentId = options.buildsAgentId.trim();
  if (!buildsAgentId) {
    throw new Error("buildsAgentId is required to build a Vorteo delivery graph.");
  }
  const tryLimit = options.tryLimit ?? 5;
  if (!Number.isInteger(tryLimit) || tryLimit < 1) {
    throw new Error("tryLimit must be a positive integer.");
  }
  const checkWaitMinutes = options.checkWaitMinutes ?? 90;
  const mergeWaitMinutes = options.mergeWaitMinutes ?? 360;
  const builds: StepDoer = { by: "existing-thread", thread: buildsAgentId };
  const graphId = options.graphId ?? VORTEO_DELIVERY_GRAPH_ID;
  const version = options.version ?? options.stage;

  let items: GraphItem[];
  if (options.stage === 1) {
    items = stage1Items(builds);
  } else {
    const checks = normalizeRequiredChecks(options.requiredChecks);
    const checksTarget = [...checks, "@{head}"].join("\n");
    if (options.stage === 2) {
      items = [
        {
          kind: "repeat",
          tryLimit,
          items: prepareAndWaitItems(builds, checksTarget, checkWaitMinutes),
        },
        step(DELIVERY_STEP_NAMES.mergeAndInstall, builds, {
          brief:
            "All required checks passed for the pinned commit. Deliver via the tracked installation workflow and merge the pull request to main. Finish with outcome 'merged' and values merge_commit, installed_commit, and served_interface, or 'blocked'.",
          outcomes: ["merged", "blocked"],
          gives: ["merge_commit", "installed_commit", "served_interface"],
        }),
        chooseBlockedOrContinue("merged"),
        step(
          DELIVERY_STEP_NAMES.waitMerged,
          {
            by: "command",
            command: { kind: "wait", signal: "pull-request-merged", target: "#{pr}" },
            retries: 0,
          },
          { timeLimitMinutes: mergeWaitMinutes },
        ),
      ];
    } else if (options.stage === 3) {
      items = [
        {
          kind: "repeat",
          tryLimit,
          items: [
            ...prepareAndWaitItems(builds, checksTarget, checkWaitMinutes),
            step(
              DELIVERY_STEP_NAMES.mergeAction,
              {
                by: "command",
                command: { kind: "action", action: DELIVERY_MERGE_ACTION },
                retries: 0,
              },
              {
                outcomes: ["merged", "out of date"],
                again: ["out of date"],
                gives: ["merge_commit"],
              },
            ),
          ],
        },
        step(DELIVERY_STEP_NAMES.installAndVerify, builds, {
          brief:
            "The pull request merged via Lean's merge gate. Deliver the merged revision via the tracked installation workflow and verify served interface and installed daemon. Finish with outcome 'installed' and values installed_commit and served_interface, or 'blocked'.",
          outcomes: ["installed", "blocked"],
          gives: ["installed_commit", "served_interface"],
        }),
        chooseBlockedOrContinue("installed"),
      ];
    } else {
      items = [
        {
          kind: "repeat",
          tryLimit,
          items: [
            ...prepareAndWaitItems(builds, checksTarget, checkWaitMinutes),
            step(
              DELIVERY_STEP_NAMES.mergeAction,
              {
                by: "command",
                command: { kind: "action", action: DELIVERY_MERGE_ACTION },
                retries: 0,
              },
              {
                outcomes: ["merged", "out of date"],
                again: ["out of date"],
                gives: ["merge_commit"],
              },
            ),
          ],
        },
        step(
          DELIVERY_STEP_NAMES.installAction,
          {
            by: "command",
            command: { kind: "action", action: DELIVERY_INSTALL_ACTION },
            retries: 0,
          },
          {
            outcomes: ["installed", "rejected", "superseded"],
            gives: ["installed_commit", "served_interface", "install_request_id"],
          },
        ),
        {
          kind: "choose",
          paths: [
            { outcome: "installed", items: [] },
            { outcome: "rejected", items: [{ kind: "end", name: "Install rejected" }] },
            { outcome: "superseded", items: [{ kind: "end", name: "Install superseded" }] },
          ],
        },
        step(DELIVERY_STEP_NAMES.verifyDelivery, builds, {
          brief:
            "The tracked installation request completed. Verify published source, served interface, and installed daemon revisions match the merged commit, then finish with 'verified' or 'blocked'.",
          outcomes: ["verified", "blocked"],
        }),
        chooseBlockedOrContinue("verified"),
      ];
    }
  }

  return {
    format: 1,
    id: graphId,
    version,
    name: `Vorteo delivery (stage ${options.stage})`,
    changesFiles: true,
    spendingLimitTokens: null,
    items,
  };
}
