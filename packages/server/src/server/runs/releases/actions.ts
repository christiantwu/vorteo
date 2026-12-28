import { stepKey } from "../daemon/labels.js";
import type { RunDriver, StepToStart, StepToStop } from "../engine/driver.js";
import type { DoerPort } from "../ports/router.js";
import type { StepLink } from "../record/moves.js";
import type { RunRecordStore } from "../record/store.js";
import {
  RELEASE_ACTIONS,
  RELEASE_CHECK_MAIN_ACTION,
  RELEASE_DEPLOY_VERIFY_ACTION,
  RELEASE_PUBLISH_TAG_ACTION,
  RELEASE_WRITE_RECORDS_ACTION,
  type ReleaseAction,
} from "./graphs.js";
import {
  claimStartedReleaseReceipt,
  writeReleaseReceipt,
  type ReleaseStepReceipt,
} from "./receipt-fence.js";

/**
 * Disconnected action doer for Milestone 8 release graphs (Beta, Promote, Roll back).
 *
 * Safety invariants:
 * - `release-check-main-unmoved` is read-only and safe to re-run after restart.
 * - `release-deploy-verify`, `release-publish-tag`, and `release-write-records` all write an
 *   atomic `started` receipt BEFORE invoking any external side effect.
 * - Re-entering or recovering a ticket whose receipt is `started` NEVER re-runs the side effect;
 *   it reports `unknown` so the graph hands control to the owner's explicit resolution step.
 * - Re-entering a ticket whose receipt is `completed`, `unknown`, or `failed` replays that exact
 *   terminal outcome without re-running the side effect.
 * - Stop and shutdown never abort an in-flight side effect mid-execution; they wait for it to
 *   settle and persist its receipt before returning.
 */

export type CheckMainResult =
  | { kind: "unmoved"; summary?: string }
  | { kind: "moved"; reason: string }
  | { kind: "failed"; reason: string };

export type DeployVerifyResult =
  | { kind: "verified"; artifactDigest: string; summary?: string }
  | { kind: "unknown"; reason: string }
  | { kind: "failed"; reason: string };

export type PublishTagResult =
  | { kind: "published"; tagName: string; tagObject: string; summary?: string }
  | { kind: "unknown"; reason: string }
  | { kind: "failed"; reason: string };

export type WriteRecordsResult =
  | { kind: "recorded"; recordsCommit: string; summary?: string }
  | { kind: "unknown"; reason: string }
  | { kind: "failed"; reason: string };

export interface ReleaseActionPorts {
  checkMainUnmoved(input: {
    runId: string;
    expectedCommit: string;
    signal: AbortSignal;
  }): Promise<CheckMainResult>;
  deployAndVerify(input: {
    idempotencyKey: string;
    runId: string;
    commit: string;
    version: string;
    signal: AbortSignal;
  }): Promise<DeployVerifyResult>;
  publishTag(input: {
    idempotencyKey: string;
    runId: string;
    commit: string;
    version: string;
    artifactDigest: string | null;
    signal: AbortSignal;
  }): Promise<PublishTagResult>;
  writeRecords(input: {
    idempotencyKey: string;
    runId: string;
    commit: string;
    version: string;
    tagName: string | null;
    artifactDigest: string | null;
    signal: AbortSignal;
  }): Promise<WriteRecordsResult>;
}

export interface ReleaseActionsOptions {
  ports: ReleaseActionPorts;
  stepDirectory: RunRecordStore["stepDirectory"];
  report: Pick<RunDriver, "finish" | "trouble">;
  now?: () => Date;
  onProblem(runId: string, error: unknown): void;
}

export interface ReleaseActions extends DoerPort {
  close(): Promise<void>;
}

const LINK: StepLink = { kind: "command" };
const SHA_40 = /^[0-9a-f]{40}$/u;

interface ActiveReleaseWork {
  key: string;
  input: StepToStart;
  action: ReleaseAction;
  stopped: boolean;
  abort: AbortController;
  inFlight: Promise<void> | null;
}

function actionOf(step: StepToStart["step"] | null): ReleaseAction | null {
  if (step?.doer.by !== "command" || step.doer.command.kind !== "action") return null;
  const { action } = step.doer.command;
  return RELEASE_ACTIONS.find((known) => known === action) ?? null;
}

function readSha40(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  return SHA_40.test(trimmed) ? trimmed : null;
}

function readNonEmpty(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function emptyGivesFor(step: StepToStart["step"]): Record<string, string> {
  const values: Record<string, string> = {};
  for (const name of step.gives) values[name] = "";
  return values;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createReleaseActions(options: ReleaseActionsOptions): ReleaseActions {
  const { ports, stepDirectory, report, onProblem } = options;
  const now = options.now ?? (() => new Date());
  const active = new Map<string, ActiveReleaseWork>();
  let closed = false;

  function drop(work: ActiveReleaseWork): void {
    if (active.get(work.key) === work) active.delete(work.key);
  }

  async function reportFinish(
    work: ActiveReleaseWork,
    outcome: string,
    values: Record<string, string>,
    summary = "",
  ): Promise<void> {
    if (work.stopped || closed) {
      drop(work);
      return;
    }
    try {
      const verdict = await report.finish(work.input.run.runId, {
        ticket: work.input.ticket,
        outcome,
        result: { values, summary, attachments: [], commit: null },
      });
      if (verdict.kind === "refused") {
        onProblem(
          work.input.run.runId,
          new Error(`Release action finish refused (${outcome}): ${verdict.reason}`),
        );
      }
    } catch (error) {
      onProblem(work.input.run.runId, error);
    } finally {
      // Keep ticket ownership in `active` until finish settlement completes.
      drop(work);
    }
  }

  async function reportTrouble(work: ActiveReleaseWork, reason: string): Promise<void> {
    if (work.stopped || closed) {
      drop(work);
      return;
    }
    try {
      await report.trouble(work.input.run.runId, work.input.ticket, "failed", reason);
    } catch (error) {
      onProblem(work.input.run.runId, error);
    } finally {
      // Keep ticket ownership in `active` until trouble settlement completes.
      drop(work);
    }
  }

  async function replayReceipt(
    work: ActiveReleaseWork,
    receipt: ReleaseStepReceipt,
  ): Promise<void> {
    if (receipt.status === "completed") {
      await reportFinish(work, receipt.outcome, receipt.values, receipt.summary);
      return;
    }
    if (receipt.status === "failed") {
      await reportTrouble(work, receipt.reason);
      return;
    }
    if (receipt.status === "unknown") {
      await reportFinish(work, "unknown", emptyGivesFor(work.input.step), receipt.reason);
      return;
    }
    // Receipt status is "started": the side effect was launched before a crash/restart and its
    // outcome is unknown. NEVER launch it a second time; hand off to the owner resolution step.
    const reason = `Release side effect "${work.action}" had an unfinished start receipt from ${receipt.startedAt} and will not be retried automatically.`;
    await reportFinish(work, "unknown", emptyGivesFor(work.input.step), reason);
  }

  async function runFencedSideEffect(
    work: ActiveReleaseWork,
    execute: () => Promise<
      | { kind: "completed"; outcome: string; values: Record<string, string>; summary: string }
      | { kind: "unknown"; reason: string }
      | { kind: "failed"; reason: string }
    >,
  ): Promise<void> {
    if (work.stopped || closed) {
      drop(work);
      return;
    }
    const stepDir = stepDirectory(work.input.run.runId, work.input.ticket);
    const startedAt = now().toISOString();
    const claim = await claimStartedReleaseReceipt(stepDir, {
      status: "started",
      action: work.action,
      idempotencyKey: work.key,
      startedAt,
    });
    if (claim.kind === "existing") {
      await replayReceipt(work, claim.receipt);
      return;
    }

    // Recheck cancellation after acquiring the claim and BEFORE launching any external operation.
    if (work.stopped || closed) {
      try {
        await writeReleaseReceipt(stepDir, {
          status: "failed",
          action: work.action,
          idempotencyKey: work.key,
          startedAt,
          finishedAt: now().toISOString(),
          reason: "Cancelled before release side effect was launched.",
        });
      } catch (error) {
        onProblem(work.input.run.runId, error);
      } finally {
        drop(work);
      }
      return;
    }

    let outcome:
      | { kind: "completed"; outcome: string; values: Record<string, string>; summary: string }
      | { kind: "unknown"; reason: string }
      | { kind: "failed"; reason: string };
    try {
      outcome = await execute();
    } catch (error) {
      // An unexpected throw after the started fence means the side effect may already have occurred.
      outcome = { kind: "unknown", reason: errorMessage(error) };
    }

    const finishedAt = now().toISOString();
    try {
      if (outcome.kind === "completed") {
        await writeReleaseReceipt(stepDir, {
          status: "completed",
          action: work.action,
          idempotencyKey: work.key,
          startedAt,
          finishedAt,
          outcome: outcome.outcome,
          values: outcome.values,
          summary: outcome.summary,
        });
        await reportFinish(work, outcome.outcome, outcome.values, outcome.summary);
        return;
      }
      if (outcome.kind === "unknown") {
        await writeReleaseReceipt(stepDir, {
          status: "unknown",
          action: work.action,
          idempotencyKey: work.key,
          startedAt,
          finishedAt,
          reason: outcome.reason,
        });
        await reportFinish(work, "unknown", emptyGivesFor(work.input.step), outcome.reason);
        return;
      }
      await writeReleaseReceipt(stepDir, {
        status: "failed",
        action: work.action,
        idempotencyKey: work.key,
        startedAt,
        finishedAt,
        reason: outcome.reason,
      });
      await reportTrouble(work, outcome.reason);
    } catch (receiptError) {
      // Side effect already ran after the started fence; report unknown so owner resolves explicitly.
      await reportFinish(
        work,
        "unknown",
        emptyGivesFor(work.input.step),
        `Could not save release receipt after side effect: ${errorMessage(receiptError)}`,
      );
    }
  }

  async function runCheckMain(work: ActiveReleaseWork): Promise<void> {
    const commit = readSha40(work.input.given.values.commit);
    if (!commit) {
      await reportTrouble(work, "Release guard requires a valid 40-char commit SHA.");
      return;
    }
    const result = await ports.checkMainUnmoved({
      runId: work.input.run.runId,
      expectedCommit: commit,
      signal: work.abort.signal,
    });
    if (result.kind === "unmoved") {
      await reportFinish(work, "unmoved", {}, result.summary ?? "");
      return;
    }
    if (result.kind === "moved") {
      await reportFinish(work, "moved", {}, result.reason);
      return;
    }
    await reportTrouble(work, result.reason);
  }

  async function runDeployVerify(work: ActiveReleaseWork): Promise<void> {
    const commit = readSha40(work.input.given.values.commit);
    const version =
      readNonEmpty(work.input.given.values.version) ??
      readNonEmpty(work.input.given.values.target_version);
    if (!commit || !version) {
      await reportTrouble(
        work,
        "Deploy and verify requires a valid 40-char commit SHA and version.",
      );
      return;
    }
    await runFencedSideEffect(work, async () => {
      const result = await ports.deployAndVerify({
        idempotencyKey: work.key,
        runId: work.input.run.runId,
        commit,
        version,
        signal: work.abort.signal,
      });
      if (result.kind === "verified") {
        const digest = readNonEmpty(result.artifactDigest);
        if (!digest) {
          return { kind: "unknown", reason: "Deploy reported verified without an artifactDigest." };
        }
        return {
          kind: "completed",
          outcome: "verified",
          values: { artifact_digest: digest },
          summary: result.summary ?? "",
        };
      }
      return result;
    });
  }

  async function runPublishTag(work: ActiveReleaseWork): Promise<void> {
    const commit = readSha40(work.input.given.values.commit);
    const version = readNonEmpty(work.input.given.values.version);
    const artifactDigest = readNonEmpty(work.input.given.values.artifact_digest);
    if (!commit || !version) {
      await reportTrouble(work, "Publish tag requires a valid 40-char commit SHA and version.");
      return;
    }
    await runFencedSideEffect(work, async () => {
      const result = await ports.publishTag({
        idempotencyKey: work.key,
        runId: work.input.run.runId,
        commit,
        version,
        artifactDigest,
        signal: work.abort.signal,
      });
      if (result.kind === "published") {
        const tagName = readNonEmpty(result.tagName);
        const tagObject = readSha40(result.tagObject);
        if (!tagName || !tagObject) {
          return {
            kind: "unknown",
            reason: "Publish tag reported published without a valid tagName and 40-char tagObject.",
          };
        }
        return {
          kind: "completed",
          outcome: "published",
          values: { tag_name: tagName, tag_object: tagObject },
          summary: result.summary ?? "",
        };
      }
      return result;
    });
  }

  async function runWriteRecords(work: ActiveReleaseWork): Promise<void> {
    const commit = readSha40(work.input.given.values.commit);
    const version =
      readNonEmpty(work.input.given.values.version) ??
      readNonEmpty(work.input.given.values.target_version);
    const artifactDigest = readNonEmpty(work.input.given.values.artifact_digest);
    const tagName = readNonEmpty(work.input.given.values.tag_name);
    if (!commit || !version) {
      await reportTrouble(
        work,
        "Write release records requires a valid 40-char commit SHA and version.",
      );
      return;
    }
    await runFencedSideEffect(work, async () => {
      const result = await ports.writeRecords({
        idempotencyKey: work.key,
        runId: work.input.run.runId,
        commit,
        version,
        tagName,
        artifactDigest,
        signal: work.abort.signal,
      });
      if (result.kind === "recorded") {
        const recordsCommit = readSha40(result.recordsCommit);
        if (!recordsCommit) {
          return {
            kind: "unknown",
            reason: "Write records reported recorded without a valid 40-char recordsCommit.",
          };
        }
        return {
          kind: "completed",
          outcome: "recorded",
          values: { records_commit: recordsCommit },
          summary: result.summary ?? "",
        };
      }
      return result;
    });
  }

  async function executeWork(work: ActiveReleaseWork): Promise<void> {
    try {
      switch (work.action) {
        case RELEASE_CHECK_MAIN_ACTION:
          await runCheckMain(work);
          return;
        case RELEASE_DEPLOY_VERIFY_ACTION:
          await runDeployVerify(work);
          return;
        case RELEASE_PUBLISH_TAG_ACTION:
          await runPublishTag(work);
          return;
        case RELEASE_WRITE_RECORDS_ACTION:
          await runWriteRecords(work);
          return;
      }
    } catch (error) {
      if (work.stopped || closed) return;
      await reportTrouble(work, errorMessage(error));
    }
  }

  function startWork(input: StepToStart): StepLink {
    const action = actionOf(input.step);
    if (!action) {
      throw new Error(`Unsupported release action on step "${input.step.name}".`);
    }
    const key = stepKey(input.run.runId, input.ticket);
    if (closed || active.has(key)) return LINK;
    const work: ActiveReleaseWork = {
      key,
      input,
      action,
      stopped: false,
      abort: new AbortController(),
      inFlight: null,
    };
    active.set(key, work);
    const task = executeWork(work).finally(() => {
      if (work.inFlight === task) work.inFlight = null;
    });
    work.inFlight = task;
    return LINK;
  }

  async function stopWork(work: ActiveReleaseWork): Promise<void> {
    work.stopped = true;
    // Never abort a release side effect mid-execution; let it settle and persist its receipt.
    if (work.action === RELEASE_CHECK_MAIN_ACTION) {
      work.abort.abort();
    }
    if (work.inFlight) {
      await work.inFlight.catch(() => undefined);
    }
    work.abort.abort();
    drop(work);
  }

  return {
    start(input) {
      return startWork(input);
    },
    async stop(stop: StepToStop) {
      const key = stepKey(stop.run.runId, stop.ticket);
      const work = active.get(key);
      if (work) await stopWork(work);
    },
    async check(check) {
      startWork(check);
    },
    async close() {
      closed = true;
      const works = [...active.values()];
      await Promise.all(works.map((work) => stopWork(work)));
    },
  };
}
