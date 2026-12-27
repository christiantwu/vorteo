import { stepKey } from "../../../runs/daemon/labels.js";
import type { StepToCheck, StepToStart, StepToStop } from "../../../runs/engine/driver.js";
import type { DoerPort } from "../../../runs/ports/router.js";
import type { StepLink } from "../../../runs/record/moves.js";
import type { LeanStateStore } from "../types.js";
import type { GraphLiveLedger, LiveBuildThreadRecord } from "./evidence-bridge.js";

/**
 * Reuses an issue's existing Build thread on send-back repairs strictly within the same
 * `(runId, repository, issue)`. Tracks per-ticket mode (`"original"` vs `"repair"`) in Factory's
 * ledger so original Build recovery and cancellation delegate to `baseAgentDoer` (preserving
 * monitoring and time limits), repairs restore monitoring cleanly, and concurrent starts are
 * serialized without leaking untracked workers on persistence failures.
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

  async function startFresh(
    scope: BuildScope,
    input: StepToStart,
    ticketKey: string,
  ): Promise<StepLink> {
    const link = await baseAgentDoer.start(input);
    if (link.kind !== "thread") return link;
    try {
      await persistNewThread(scope, link.agentId, ticketKey);
    } catch (error) {
      await baseAgentDoer
        .stop({ run: input.run, ticket: input.ticket, step: input.step, link, why: "stop" })
        .catch(() => undefined);
      throw error;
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
          return baseAgentDoer.start(input);
        }
        if (saved && (await isThreadUsable(saved.agentId))) {
          await persistRepairTicket(scope, saved.agentId, ticketKey);
          await deliverRepairBrief({ agentId: saved.agentId, start: input });
          return { kind: "thread", agentId: saved.agentId };
        }
        return startFresh(scope, input, ticketKey);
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

      await inBuildTurn(turnKey, async () => {
        const saved = await recordedForScope(scope);
        const isRepair =
          stop.link?.kind === "thread" &&
          saved?.agentId === stop.link.agentId &&
          saved.tickets?.[ticketKey] === "repair";
        if (isRepair && saved && stopRepairBrief) {
          await stopRepairBrief({ agentId: saved.agentId, stop });
          return;
        }
        await baseAgentDoer.stop(stop);
      });
    },
  };
}
