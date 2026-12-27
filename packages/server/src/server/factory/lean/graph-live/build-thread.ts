import { stepKey } from "../../../runs/daemon/labels.js";
import type { StepToCheck, StepToStart, StepToStop } from "../../../runs/engine/driver.js";
import type { DoerPort } from "../../../runs/ports/router.js";
import type { StepLink } from "../../../runs/record/moves.js";
import type { LeanStateStore } from "../types.js";
import type { GraphLiveLedger, LiveBuildThreadRecord } from "./evidence-bridge.js";

/**
 * Reuses an issue's existing Build thread on send-back repairs strictly within the same
 * `(runId, repository, issue)`. Tracks per-ticket mode (`"original"` vs `"repair"`) in Factory's
 * ledger so original Build recovery and cancellation delegate to `baseAgentDoer`, repairs restore
 * monitoring cleanly, concurrent starts are serialized without leaking untracked workers, and
 * `stop()` propagates immediately to any in-flight start or repair without deadlocking behind the
 * start serialization turn.
 */

export interface BuildThreadReuseOptions {
  projectId: string;
  state: LeanStateStore;
  baseAgentDoer: DoerPort;
  /** Whether a recorded Build thread still exists and is unarchived on this Host. */
  isThreadUsable(agentId: string): Promise<boolean>;
  /**
   * Rebinds the Build thread to the new repair ticket and delivers its brief without creating a
   * new thread. Must be idempotent on crash/restart for the same ticket.
   */
  deliverRepairBrief(input: { agentId: string; start: StepToStart }): Promise<void>;
  /**
   * Optional recovery hook for an already-started `"repair"` Build ticket after a daemon restart
   * (restoring monitoring/reminders/time limits). Falls back to `deliverRepairBrief` when omitted.
   */
  checkRepairBrief?: (input: { agentId: string; check: StepToCheck }) => Promise<void>;
  /** Stops/cancels a repair brief on a reused Build thread without archiving the thread. */
  stopRepairBrief?: (input: { agentId: string; stop: StepToStop }) => Promise<void>;
  /** Optional provider metadata lookup when recording a newly created Build thread. */
  describeThread?: (agentId: string) => Promise<{
    providerType: string | null;
    account: string | null;
    accountDefinition: string | null;
  } | null>;
  now(): Date;
}

interface BuildScope {
  runId: string;
  repository: string;
  issue: number;
}

interface InFlightBuild {
  mode: "original" | "repair";
  agentId: string | null;
  cancelled: boolean;
  stopArg: StepToStop | null;
}

function scopeOfBuildStep(input: Pick<StepToStart, "run" | "step">): BuildScope | null {
  if (input.step.name !== "Build" || input.step.doer.by !== "agent-profile") return null;
  const { workItem } = input.run;
  if (workItem?.kind !== "issue") return null;
  return { runId: input.run.runId, repository: workItem.repository, issue: workItem.number };
}

function matchesScope(record: LiveBuildThreadRecord | undefined, scope: BuildScope): boolean {
  if (!record) return false;
  return (
    record.runId === scope.runId &&
    record.issue === scope.issue &&
    record.repository.toLowerCase() === scope.repository.toLowerCase()
  );
}

export function createBuildThreadReusePort({
  projectId,
  state,
  baseAgentDoer,
  isThreadUsable,
  deliverRepairBrief,
  checkRepairBrief,
  stopRepairBrief,
  describeThread,
  now,
}: BuildThreadReuseOptions): DoerPort {
  const turns = new Map<string, Promise<void>>();
  const inFlight = new Map<string, InFlightBuild>();
  const earlyStops = new Map<string, StepToStop>();

  function inBuildTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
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
  }

  async function recordedForScope(scope: BuildScope): Promise<LiveBuildThreadRecord | null> {
    const ledger = (await state.read(projectId)) as GraphLiveLedger;
    const byRun = ledger.graphLiveBuildThreadsByRun?.[scope.runId];
    if (matchesScope(byRun, scope)) return byRun ?? null;
    const byIssue = ledger.graphLiveBuildThreads?.[scope.issue];
    return matchesScope(byIssue, scope) ? (byIssue ?? null) : null;
  }

  async function persistNewThread(
    scope: BuildScope,
    agentId: string,
    ticketKey: string,
  ): Promise<void> {
    const meta = (await describeThread?.(agentId)) ?? null;
    await state.mutate(projectId, (rawLedger) => {
      const ledger = rawLedger as GraphLiveLedger;
      const previous = ledger.graphLiveBuildThreadsByRun?.[scope.runId];
      const openedAt = now().toISOString();
      const attempt = previous && previous.agentId !== agentId ? previous.attempt + 1 : 1;
      const tickets = {
        ...(previous?.agentId === agentId ? previous.tickets : {}),
        [ticketKey]: "original" as const,
      };
      const record: LiveBuildThreadRecord = {
        issue: scope.issue,
        repository: scope.repository,
        runId: scope.runId,
        agentId,
        providerType: meta?.providerType ?? null,
        account: meta?.account ?? null,
        accountDefinition: meta?.accountDefinition ?? null,
        openedAt,
        attempt,
        tickets,
      };
      (ledger.graphLiveBuildThreadsByRun ??= {})[scope.runId] = record;
      (ledger.graphLiveBuildThreads ??= {})[scope.issue] = structuredClone(record);
    });
  }

  async function persistRepairTicket(
    scope: BuildScope,
    agentId: string,
    ticketKey: string,
  ): Promise<void> {
    await state.mutate(projectId, (rawLedger) => {
      const ledger = rawLedger as GraphLiveLedger;
      const saved =
        ledger.graphLiveBuildThreadsByRun?.[scope.runId] ??
        ledger.graphLiveBuildThreads?.[scope.issue];
      if (!saved || !matchesScope(saved, scope) || saved.agentId !== agentId) return;
      const updated: LiveBuildThreadRecord = {
        ...saved,
        tickets: { ...saved.tickets, [ticketKey]: "repair" },
      };
      (ledger.graphLiveBuildThreadsByRun ??= {})[scope.runId] = updated;
      (ledger.graphLiveBuildThreads ??= {})[scope.issue] = structuredClone(updated);
    });
  }

  async function runRepairStart(
    scope: BuildScope,
    agentId: string,
    input: StepToStart,
    ticketKey: string,
  ): Promise<StepLink> {
    const early = earlyStops.get(ticketKey);
    earlyStops.delete(ticketKey);
    const link: StepLink = { kind: "thread", agentId };
    if (early) {
      if (stopRepairBrief) await stopRepairBrief({ agentId, stop: { ...early, link } });
      throw new Error("Build repair step was stopped before delivery.");
    }
    const entry: InFlightBuild = { mode: "repair", agentId, cancelled: false, stopArg: null };
    inFlight.set(ticketKey, entry);
    try {
      await persistRepairTicket(scope, agentId, ticketKey);
      if (entry.cancelled) {
        throw new Error("Build repair step was stopped before delivery.");
      }
      await deliverRepairBrief({ agentId, start: input });
    } finally {
      if (inFlight.get(ticketKey) === entry) inFlight.delete(ticketKey);
    }
    if (entry.cancelled && entry.stopArg && stopRepairBrief) {
      await stopRepairBrief({ agentId, stop: { ...entry.stopArg, link } });
    }
    return link;
  }

  async function runOriginalStart(
    scope: BuildScope,
    input: StepToStart,
    ticketKey: string,
    shouldPersist: boolean,
  ): Promise<StepLink> {
    const early = earlyStops.get(ticketKey);
    earlyStops.delete(ticketKey);
    if (early) {
      throw new Error("Build step was stopped before start.");
    }
    const entry: InFlightBuild = {
      mode: "original",
      agentId: null,
      cancelled: false,
      stopArg: null,
    };
    inFlight.set(ticketKey, entry);
    let link: StepLink;
    try {
      link = await baseAgentDoer.start(input);
    } finally {
      if (inFlight.get(ticketKey) === entry) inFlight.delete(ticketKey);
    }
    if (link.kind === "thread" && shouldPersist) {
      try {
        await persistNewThread(scope, link.agentId, ticketKey);
      } catch (error) {
        await baseAgentDoer
          .stop({ run: input.run, ticket: input.ticket, step: input.step, link, why: "stop" })
          .catch(() => undefined);
        throw error;
      }
    }
    if (entry.cancelled) {
      const stopCall: StepToStop = entry.stopArg
        ? { ...entry.stopArg, link }
        : { run: input.run, ticket: input.ticket, step: input.step, link, why: "stop" };
      await baseAgentDoer.stop(stopCall);
    }
    return link;
  }

  return {
    async start(input: StepToStart): Promise<StepLink> {
      const scope = scopeOfBuildStep(input);
      if (!scope) return baseAgentDoer.start(input);
      const turnKey = `${scope.runId}:${scope.issue}`;
      const ticketKey = stepKey(scope.runId, input.ticket);

      return inBuildTurn(turnKey, async () => {
        const saved = await recordedForScope(scope);
        const existingMode = saved?.tickets?.[ticketKey];
        if (existingMode === "original") {
          return runOriginalStart(scope, input, ticketKey, false);
        }
        if (saved && (await isThreadUsable(saved.agentId))) {
          return runRepairStart(scope, saved.agentId, input, ticketKey);
        }
        return runOriginalStart(scope, input, ticketKey, true);
      });
    },

    async check(input: StepToCheck): Promise<void> {
      const scope = scopeOfBuildStep(input);
      if (!scope) {
        await baseAgentDoer.check(input);
        return;
      }
      const turnKey = `${scope.runId}:${scope.issue}`;
      const ticketKey = stepKey(scope.runId, input.ticket);

      await inBuildTurn(turnKey, async () => {
        const saved = await recordedForScope(scope);
        const isRepair =
          input.link.kind === "thread" &&
          saved?.agentId === input.link.agentId &&
          saved.tickets?.[ticketKey] === "repair";
        if (isRepair && saved && (await isThreadUsable(saved.agentId))) {
          if (checkRepairBrief) {
            await checkRepairBrief({ agentId: saved.agentId, check: input });
          } else {
            await deliverRepairBrief({ agentId: saved.agentId, start: input });
          }
          return;
        }
        // Original Build tickets AND missing/archived repair threads delegate to baseAgentDoer
        // so monitoring, time limits, and missing-thread failure behave consistently.
        await baseAgentDoer.check(input);
      });
    },

    async stop(stop: StepToStop): Promise<void> {
      const scope = stop.step ? scopeOfBuildStep({ run: stop.run, step: stop.step }) : null;
      if (!scope) {
        await baseAgentDoer.stop(stop);
        return;
      }
      const turnKey = `${scope.runId}:${scope.issue}`;
      const ticketKey = stepKey(scope.runId, stop.ticket);

      // Propagate immediately to any in-flight start or repair BEFORE awaiting the serialized turn.
      const active = inFlight.get(ticketKey);
      if (active) {
        active.cancelled = true;
        active.stopArg = stop;
        if (active.mode === "repair" && active.agentId && stopRepairBrief) {
          await stopRepairBrief({ agentId: active.agentId, stop });
          return;
        }
        await baseAgentDoer.stop(stop);
        return;
      }

      if (!stop.link && turns.has(turnKey)) {
        earlyStops.set(ticketKey, stop);
      }

      const saved = await recordedForScope(scope);
      const isRepair =
        saved !== null &&
        saved.tickets?.[ticketKey] === "repair" &&
        (stop.link === null ||
          (stop.link.kind === "thread" && stop.link.agentId === saved.agentId));
      if (isRepair && stopRepairBrief) {
        await stopRepairBrief({ agentId: saved.agentId, stop });
        return;
      }
      await baseAgentDoer.stop(stop);
    },
  };
}
