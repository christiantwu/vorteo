import type { GraphItem, GraphStep, SavedGraph, StepDoer } from "../graph/schema.js";

/**
 * Milestone 8 Slice 8A — Release graphs (Beta, Promote, Roll back).
 *
 * Follows the architecture decisions in `docs/graph-engine.md`:
 * - Preparing release notes/context is an agent or borrowed-thread step.
 * - Checking that `main` did not move is a read-only guard action step.
 * - Deploy/verify, publishing tags, and writing release records are built-in action steps with
 *   durable receipt fencing and zero automatic retries.
 * - Any side-effect action whose outcome is `unknown` (for example after a crash mid-effect)
 *   routes directly to an explicit owner decision step (`by: "you"`), never retrying automatically.
 * - Adding to Factory's release list stays Factory bookkeeping, and the existing release executor
 *   (`factory/lean/delivery/executor.ts`) remains untouched until these graphs qualify.
 */

export const RELEASE_GRAPH_IDS = {
  beta: "release-beta",
  promote: "release-promote",
  rollback: "release-rollback",
} as const;

export type ReleaseGraphKind = keyof typeof RELEASE_GRAPH_IDS;

export const RELEASE_CHECK_MAIN_ACTION = "release-check-main-unmoved";
export const RELEASE_DEPLOY_VERIFY_ACTION = "release-deploy-verify";
export const RELEASE_PUBLISH_TAG_ACTION = "release-publish-tag";
export const RELEASE_WRITE_RECORDS_ACTION = "release-write-records";

export const RELEASE_ACTIONS = [
  RELEASE_CHECK_MAIN_ACTION,
  RELEASE_DEPLOY_VERIFY_ACTION,
  RELEASE_PUBLISH_TAG_ACTION,
  RELEASE_WRITE_RECORDS_ACTION,
] as const;
export type ReleaseAction = (typeof RELEASE_ACTIONS)[number];

export const RELEASE_STEP_NAMES = {
  prepareBeta: "Prepare beta release",
  preparePromote: "Prepare promotion",
  prepareRollback: "Prepare rollback",
  approvePromote: "Approve promotion",
  approveRollback: "Approve rollback",
  checkMain: "Check main did not move",
  deployBeta: "Deploy and verify beta",
  deployStable: "Deploy and verify stable",
  restoreRollback: "Restore and verify release",
  publishBetaTag: "Publish beta tag",
  publishStableTag: "Publish stable tag",
  writeRecords: "Write release records",
  writeRollbackRecords: "Write rollback records",
  resolveUnknownDeploy: "Resolve unknown deploy",
  resolveUnknownTag: "Resolve unknown tag push",
  resolveUnknownRecords: "Resolve unknown records write",
} as const;

export type ReleasePreparer =
  | { by: "agent-profile"; profile: string }
  | { by: "existing-thread"; thread: string };

export interface ReleaseGraphOptions {
  kind: ReleaseGraphKind;
  preparer: ReleasePreparer;
  graphId?: string;
  version?: number;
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

function preparerDoer(preparer: ReleasePreparer): StepDoer {
  if (preparer.by === "existing-thread") {
    const thread = preparer.thread.trim();
    if (!thread) throw new Error("preparer.thread is required.");
    return { by: "existing-thread", thread };
  }
  const profile = preparer.profile.trim();
  if (!profile) throw new Error("preparer.profile is required.");
  return {
    by: "agent-profile",
    profile,
    otherAccountThan: null,
    oneAtATime: false,
  };
}

function chooseOrEnd(continueOutcome: string, stopOutcome: string, endName: string): GraphItem {
  return {
    kind: "choose",
    paths: [
      { outcome: continueOutcome, items: [] },
      { outcome: stopOutcome, items: [{ kind: "end", name: endName }] },
    ],
  };
}

function resolveUnknownBranch(
  successOutcome: string,
  resolveStepName: string,
  brief: string,
  abortEndName: string,
): GraphItem {
  return {
    kind: "choose",
    paths: [
      { outcome: successOutcome, items: [] },
      {
        outcome: "unknown",
        items: [
          step(
            resolveStepName,
            { by: "you" },
            {
              brief,
              outcomes: ["confirmed", "abort"],
            },
          ),
          chooseOrEnd("confirmed", "abort", abortEndName),
        ],
      },
    ],
  };
}

function checkMainItems(): GraphItem[] {
  return [
    step(
      RELEASE_STEP_NAMES.checkMain,
      {
        by: "command",
        command: { kind: "action", action: RELEASE_CHECK_MAIN_ACTION },
        retries: 0,
      },
      { outcomes: ["unmoved", "moved"] },
    ),
    chooseOrEnd("unmoved", "moved", "Main moved"),
  ];
}

function deployVerifyItems(stepName: string): GraphItem[] {
  return [
    step(
      stepName,
      {
        by: "command",
        command: { kind: "action", action: RELEASE_DEPLOY_VERIFY_ACTION },
        retries: 0,
      },
      {
        outcomes: ["verified", "unknown"],
        gives: ["artifact_digest"],
      },
    ),
    resolveUnknownBranch(
      "verified",
      RELEASE_STEP_NAMES.resolveUnknownDeploy,
      "The deploy or verification side effect started before a crash or interruption, so its outcome is unknown and will not retry automatically. Inspect the deployment and confirm whether it succeeded or abort the release.",
      "Aborted after unknown deploy",
    ),
  ];
}

function publishTagItems(stepName: string): GraphItem[] {
  return [
    step(
      stepName,
      {
        by: "command",
        command: { kind: "action", action: RELEASE_PUBLISH_TAG_ACTION },
        retries: 0,
      },
      {
        outcomes: ["published", "unknown"],
        gives: ["tag_name", "tag_object"],
      },
    ),
    resolveUnknownBranch(
      "published",
      RELEASE_STEP_NAMES.resolveUnknownTag,
      "The release tag push started before a crash or interruption, so its outcome is unknown and will not retry automatically. Check GitHub tags and confirm whether the tag published or abort the release.",
      "Aborted after unknown tag push",
    ),
  ];
}

function writeRecordsItems(stepName: string): GraphItem[] {
  return [
    step(
      stepName,
      {
        by: "command",
        command: { kind: "action", action: RELEASE_WRITE_RECORDS_ACTION },
        retries: 0,
      },
      {
        outcomes: ["recorded", "unknown"],
        gives: ["records_commit"],
      },
    ),
    resolveUnknownBranch(
      "recorded",
      RELEASE_STEP_NAMES.resolveUnknownRecords,
      "Writing the release records started before a crash or interruption, so its outcome is unknown and will not retry automatically. Verify whether the records commit landed or abort the release.",
      "Aborted after unknown records write",
    ),
  ];
}

export function buildReleaseGraph(options: ReleaseGraphOptions): SavedGraph {
  const prep = preparerDoer(options.preparer);
  const graphId = options.graphId ?? RELEASE_GRAPH_IDS[options.kind];
  const version = options.version ?? 1;

  if (options.kind === "beta") {
    return {
      format: 1,
      id: graphId,
      version,
      name: "Release: Beta",
      changesFiles: true,
      spendingLimitTokens: null,
      items: [
        step(RELEASE_STEP_NAMES.prepareBeta, prep, {
          brief:
            "Prepare beta release notes and verify the target commit and version. Finish with outcome 'ready' and values version, commit (40-char SHA), and notes_digest, or 'blocked' supplying empty strings for version, commit, and notes_digest.",
          outcomes: ["ready", "blocked"],
          gives: ["version", "commit", "notes_digest"],
        }),
        chooseOrEnd("ready", "blocked", "Blocked"),
        ...checkMainItems(),
        ...deployVerifyItems(RELEASE_STEP_NAMES.deployBeta),
        ...publishTagItems(RELEASE_STEP_NAMES.publishBetaTag),
        ...writeRecordsItems(RELEASE_STEP_NAMES.writeRecords),
      ],
    };
  }

  if (options.kind === "promote") {
    return {
      format: 1,
      id: graphId,
      version,
      name: "Release: Promote to Stable",
      changesFiles: true,
      spendingLimitTokens: null,
      items: [
        step(RELEASE_STEP_NAMES.preparePromote, prep, {
          brief:
            "Prepare stable promotion notes from the selected beta release. Finish with outcome 'ready' and values version, commit (40-char SHA), beta_release_id, and notes_digest, or 'blocked' supplying empty strings for version, commit, beta_release_id, and notes_digest.",
          outcomes: ["ready", "blocked"],
          gives: ["version", "commit", "beta_release_id", "notes_digest"],
        }),
        chooseOrEnd("ready", "blocked", "Blocked"),
        step(
          RELEASE_STEP_NAMES.approvePromote,
          { by: "you" },
          {
            brief:
              "Approve promoting this verified beta release to Stable, or reject to stop before any deployment or tag push.",
            outcomes: ["approved", "rejected"],
          },
        ),
        chooseOrEnd("approved", "rejected", "Rejected by owner"),
        ...checkMainItems(),
        ...deployVerifyItems(RELEASE_STEP_NAMES.deployStable),
        ...publishTagItems(RELEASE_STEP_NAMES.publishStableTag),
        ...writeRecordsItems(RELEASE_STEP_NAMES.writeRecords),
      ],
    };
  }

  return {
    format: 1,
    id: graphId,
    version,
    name: "Release: Roll back",
    changesFiles: true,
    spendingLimitTokens: null,
    items: [
      step(RELEASE_STEP_NAMES.prepareRollback, prep, {
        brief:
          "Identify the previous known-good release to restore and prepare rollback notes. Finish with outcome 'ready' and values target_version, commit (40-char SHA), target_release_id, and notes_digest, or 'blocked' supplying empty strings for target_version, commit, target_release_id, and notes_digest.",
        outcomes: ["ready", "blocked"],
        gives: ["target_version", "commit", "target_release_id", "notes_digest"],
      }),
      chooseOrEnd("ready", "blocked", "Blocked"),
      step(
        RELEASE_STEP_NAMES.approveRollback,
        { by: "you" },
        {
          brief:
            "Approve rolling back production to the prepared release target, or reject to leave production unchanged.",
          outcomes: ["approved", "rejected"],
        },
      ),
      chooseOrEnd("approved", "rejected", "Rejected by owner"),
      ...checkMainItems(),
      ...deployVerifyItems(RELEASE_STEP_NAMES.restoreRollback),
      ...writeRecordsItems(RELEASE_STEP_NAMES.writeRollbackRecords),
    ],
  };
}
