import { stepKey } from "../daemon/labels.js";
import type { RunDriver, StepToStart, StepToStop } from "../engine/driver.js";
import type { DoerPort } from "../ports/router.js";
import { scheduleTimeout, type Schedule } from "../ports/schedule.js";
import type { StepLink } from "../record/moves.js";
import {
  DELIVERY_ACTIONS,
  DELIVERY_INSTALL_ACTION,
  DELIVERY_MERGE_ACTION,
  type DeliveryAction,
} from "./graphs.js";

/**
 * Disconnected action doer for Vorteo delivery Stages 3 and 4:
 * - `merge`: delegates to an injected merge gate (Lean's untouched merge gate) pinned to the exact
 *   PR and 40-char head commit from the run's named values.
 * - `delivery-install-request`: submits an idempotency-keyed tracked installation request through
 *   the installation coordinator and observes its recorded owner decision and completion receipt.
 *   Never approves on the owner's behalf and never bypasses installation controls.
 *
 * Not wired into `openGraphRuns` or `bootstrap.ts` until earlier delivery stages qualify.
 */

export type DeliveryMergeOutcome =
  | { kind: "merged"; mergeCommit: string; summary?: string }
  | { kind: "out-of-date"; reason: string }
  | { kind: "waiting"; reason: string }
  | { kind: "refused"; reason: string };

export type DeliveryInstallStatus =
  | { kind: "pending"; reason: string }
  | { kind: "installed"; installedCommit: string; servedInterface: string; summary?: string }
  | { kind: "rejected"; reason: string }
  | { kind: "superseded"; reason: string }
  | { kind: "failed"; reason: string };

export interface DeliveryActionPorts {
  mergeThroughGate(input: {
    idempotencyKey: string;
    runId: string;
    pr: number;
    expectedHead: string;
    signal: AbortSignal;
  }): Promise<DeliveryMergeOutcome>;
  submitInstallRequest(input: {
    idempotencyKey: string;
    runId: string;
    commit: string;
    signal: AbortSignal;
  }): Promise<{ requestId: string }>;
  inspectInstallRequest(input: {
    requestId: string;
    signal: AbortSignal;
  }): Promise<DeliveryInstallStatus>;
}

export interface DeliveryActionsOptions {
  ports: DeliveryActionPorts;
  report: Pick<RunDriver, "finish" | "trouble">;
  now?: () => number;
  schedule?: Schedule;
  pollIntervalMs?: number;
  onProblem(runId: string, error: unknown): void;
}

export interface DeliveryActions extends DoerPort {
  close(): Promise<void>;
}

const LINK: StepLink = { kind: "command" };
const SHA_40 = /^[0-9a-f]{40}$/u;
const DEFAULT_POLL_MS = 60_000;

interface ActiveWork {
  key: string;
  input: StepToStart;
  action: DeliveryAction;
  stopped: boolean;
  cancelTimer: () => void;
  /** Passed only to uninterrupted side-effect calls (merge / submit); never aborted mid-call. */
  sideEffectAbort: AbortController;
  /** Passed only to read-only inspection calls; aborted promptly on stop() / close(). */
  inspectAbort: AbortController | null;
  inFlight: Promise<void> | null;
  installRequestId: string | null;
}

function actionOf(step: StepToStart["step"] | null): DeliveryAction | null {
  if (step?.doer.by !== "command" || step.doer.command.kind !== "action") return null;
  const { action } = step.doer.command;
  return DELIVERY_ACTIONS.find((known) => known === action) ?? null;
}

function readSha40(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  return SHA_40.test(trimmed) ? trimmed : null;
}

function readPrNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^[1-9]\d{0,8}$/u.test(value.trim())) {
    return Number(value.trim());
  }
  return null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createDeliveryActions(options: DeliveryActionsOptions): DeliveryActions {
  const { ports, report, onProblem } = options;
  const schedule = options.schedule ?? scheduleTimeout;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_MS;
  const active = new Map<string, ActiveWork>();
  let closed = false;

  function drop(work: ActiveWork): void {
    work.cancelTimer();
    if (active.get(work.key) === work) active.delete(work.key);
  }

  function scheduleNextLook(work: ActiveWork): void {
    if (work.stopped || closed) return;
    work.cancelTimer();
    work.cancelTimer = schedule(pollIntervalMs, () => {
      if (work.stopped || closed) return;
      void runLook(work);
    });
  }

  async function reportFinish(
    work: ActiveWork,
    outcome: string,
    values: Record<string, string> = {},
    summary?: string,
  ): Promise<void> {
    if (work.stopped || closed) return;
    work.cancelTimer();
    try {
      const verdict = await report.finish(work.input.run.runId, {
        ticket: work.input.ticket,
        outcome,
        result: {
          values,
          summary: summary ?? "",
          attachments: [],
          commit: null,
        },
      });
      if (verdict.kind === "refused") {
        onProblem(
          work.input.run.runId,
          new Error(`Delivery action finish refused (${outcome}): ${verdict.reason}`),
        );
      }
    } catch (error) {
      onProblem(work.input.run.runId, error);
    } finally {
      // Keep ticket ownership in `active` until report settlement finishes so concurrent check()
      // calls cannot trigger duplicate side-effect submissions.
      drop(work);
    }
  }

  async function reportTrouble(work: ActiveWork, reason: string): Promise<void> {
    if (work.stopped || closed) return;
    work.cancelTimer();
    try {
      await report.trouble(work.input.run.runId, work.input.ticket, "failed", reason);
    } catch (error) {
      onProblem(work.input.run.runId, error);
    } finally {
      drop(work);
    }
  }

  async function lookMerge(work: ActiveWork): Promise<void> {
    const pr = readPrNumber(work.input.given.values.pr);
    const expectedHead = readSha40(work.input.given.values.head);
    if (pr === null || expectedHead === null) {
      await reportTrouble(
        work,
        "Delivery merge action requires valid pr number and 40-char head commit from earlier steps.",
      );
      return;
    }
    const verdict = await ports.mergeThroughGate({
      idempotencyKey: work.key,
      runId: work.input.run.runId,
      pr,
      expectedHead,
      signal: work.sideEffectAbort.signal,
    });
    if (work.stopped || closed) return;
    switch (verdict.kind) {
      case "merged": {
        const mergeCommit = readSha40(verdict.mergeCommit);
        if (!mergeCommit) {
          await reportTrouble(
            work,
            `Merge gate returned an invalid merge commit "${verdict.mergeCommit}".`,
          );
          return;
        }
        await reportFinish(work, "merged", { merge_commit: mergeCommit }, verdict.summary);
        return;
      }
      case "out-of-date":
        await reportFinish(work, "out of date", { merge_commit: "" }, verdict.reason);
        return;
      case "waiting":
        scheduleNextLook(work);
        return;
      case "refused":
        await reportTrouble(work, verdict.reason);
        return;
    }
  }

  async function lookInstall(work: ActiveWork): Promise<void> {
    const commit = readSha40(work.input.given.values.merge_commit);
    if (!commit) {
      await reportTrouble(
        work,
        "Delivery install action requires a valid 40-char merge_commit from the Merge step.",
      );
      return;
    }
    if (!work.installRequestId) {
      const submitted = await ports.submitInstallRequest({
        idempotencyKey: work.key,
        runId: work.input.run.runId,
        commit,
        signal: work.sideEffectAbort.signal,
      });
      if (!submitted.requestId.trim()) {
        await reportTrouble(work, "Installation coordinator returned an empty requestId.");
        return;
      }
      work.installRequestId = submitted.requestId.trim();
      if (work.stopped || closed) return;
    }
    const inspectAbort = new AbortController();
    work.inspectAbort = inspectAbort;
    let status: DeliveryInstallStatus;
    try {
      status = await ports.inspectInstallRequest({
        requestId: work.installRequestId,
        signal: inspectAbort.signal,
      });
    } finally {
      if (work.inspectAbort === inspectAbort) work.inspectAbort = null;
    }
    if (work.stopped || closed) return;
    switch (status.kind) {
      case "pending":
        scheduleNextLook(work);
        return;
      case "installed": {
        const installedCommit = readSha40(status.installedCommit);
        const servedInterface = status.servedInterface.trim();
        if (!installedCommit || !servedInterface) {
          await reportTrouble(
            work,
            "Installation completion receipt must include a 40-char installedCommit and servedInterface.",
          );
          return;
        }
        if (installedCommit !== commit) {
          await reportTrouble(
            work,
            `Installed commit ${installedCommit} does not match requested merge commit ${commit}.`,
          );
          return;
        }
        await reportFinish(
          work,
          "installed",
          {
            installed_commit: installedCommit,
            served_interface: servedInterface,
            install_request_id: work.installRequestId,
          },
          status.summary,
        );
        return;
      }
      case "rejected":
        await reportFinish(
          work,
          "rejected",
          {
            installed_commit: "",
            served_interface: "",
            install_request_id: work.installRequestId,
          },
          status.reason,
        );
        return;
      case "superseded":
        await reportFinish(
          work,
          "superseded",
          {
            installed_commit: "",
            served_interface: "",
            install_request_id: work.installRequestId,
          },
          status.reason,
        );
        return;
      case "failed":
        await reportTrouble(work, status.reason);
        return;
    }
  }

  async function runLook(work: ActiveWork): Promise<void> {
    if (work.stopped || closed || work.inFlight) return;
    const task = (async () => {
      try {
        if (work.action === DELIVERY_MERGE_ACTION) {
          await lookMerge(work);
        } else if (work.action === DELIVERY_INSTALL_ACTION) {
          await lookInstall(work);
        }
      } catch (error) {
        if (work.stopped || closed || work.inspectAbort?.signal.aborted) return;
        await reportTrouble(work, errorMessage(error));
      }
    })();
    work.inFlight = task;
    try {
      await task;
    } finally {
      if (work.inFlight === task) work.inFlight = null;
    }
  }

  function startWork(input: StepToStart): StepLink {
    const action = actionOf(input.step);
    if (!action) {
      throw new Error(`Unsupported delivery action on step "${input.step.name}".`);
    }
    const key = stepKey(input.run.runId, input.ticket);
    if (closed || active.has(key)) return LINK;
    const work: ActiveWork = {
      key,
      input,
      action,
      stopped: false,
      cancelTimer: () => {},
      sideEffectAbort: new AbortController(),
      inspectAbort: null,
      inFlight: null,
      installRequestId: null,
    };
    active.set(key, work);
    void runLook(work);
    return LINK;
  }

  async function stopWork(work: ActiveWork): Promise<void> {
    work.stopped = true;
    work.cancelTimer();
    // Abort read-only inspection promptly so shutdown never deadlocks, while letting an in-flight
    // merge or install submission settle uninterrupted before cleaning up.
    work.inspectAbort?.abort();
    if (work.inFlight) {
      await work.inFlight.catch(() => undefined);
    }
    work.sideEffectAbort.abort();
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
