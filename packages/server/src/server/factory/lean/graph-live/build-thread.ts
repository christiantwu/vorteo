import type { StepToCheck, StepToStart, StepToStop } from "../../../runs/engine/driver.js";
import type { DoerPort } from "../../../runs/ports/router.js";
import type { StepLink } from "../../../runs/record/moves.js";
import type { LeanStateStore } from "../types.js";
import type { GraphLiveLedger } from "./evidence-bridge.js";

/**
 * Reuses an issue's existing Build thread on send-back repairs (from Checks, Review, Security
 * review, Test-change review, Accept, or out-of-date loop-backs), persisted in Factory's ledger so
 * reuse survives daemon restarts. Every other agent step delegates directly to `baseAgentDoer`.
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

function issueOfBuildStep(input: Pick<StepToStart, "run" | "step">): number | null {
  if (input.step.name !== "Build" || input.step.doer.by !== "agent-profile") return null;
  return input.run.workItem?.kind === "issue" ? input.run.workItem.number : null;
}

export function createBuildThreadReusePort({
  projectId,
  state,
  baseAgentDoer,
  isThreadUsable,
  deliverRepairBrief,
  stopRepairBrief,
  describeThread,
  now,
}: BuildThreadReuseOptions): DoerPort {
  async function recordedThreadOf(issue: number): Promise<string | null> {
    const ledger = (await state.read(projectId)) as GraphLiveLedger;
    const saved = ledger.graphLiveBuildThreads?.[issue];
    return saved?.agentId ?? null;
  }

  async function persistNewThread(issue: number, runId: string, agentId: string): Promise<void> {
    const meta = (await describeThread?.(agentId)) ?? null;
    await state.mutate(projectId, (rawLedger) => {
      const ledger = rawLedger as GraphLiveLedger;
      const previous = ledger.graphLiveBuildThreads?.[issue];
      if (previous?.agentId === agentId) return;
      const openedAt = now().toISOString();
      const attempt = previous ? previous.attempt + 1 : 1;
      (ledger.graphLiveBuildThreads ??= {})[issue] = {
        issue,
        runId,
        agentId,
        providerType: meta?.providerType ?? null,
        account: meta?.account ?? null,
        accountDefinition: meta?.accountDefinition ?? null,
        openedAt,
        attempt,
      };
    });
  }

  return {
    async start(input: StepToStart): Promise<StepLink> {
      const issue = issueOfBuildStep(input);
      if (issue === null) return baseAgentDoer.start(input);

      const existing = await recordedThreadOf(issue);
      if (existing && (await isThreadUsable(existing))) {
        await deliverRepairBrief({ agentId: existing, start: input });
        return { kind: "thread", agentId: existing };
      }

      const link = await baseAgentDoer.start(input);
      if (link.kind === "thread") {
        await persistNewThread(issue, input.run.runId, link.agentId);
      }
      return link;
    },

    async check(input: StepToCheck): Promise<void> {
      const issue = issueOfBuildStep(input);
      if (issue === null) {
        await baseAgentDoer.check(input);
        return;
      }
      const existing = await recordedThreadOf(issue);
      if (input.link.kind === "thread" && existing === input.link.agentId) {
        if (await isThreadUsable(existing)) {
          await deliverRepairBrief({ agentId: existing, start: input });
          return;
        }
      }
      await baseAgentDoer.check(input);
    },

    async stop(stop: StepToStop): Promise<void> {
      const issue = stop.step ? issueOfBuildStep({ run: stop.run, step: stop.step }) : null;
      if (issue !== null && stop.link?.kind === "thread" && stopRepairBrief) {
        const existing = await recordedThreadOf(issue);
        if (existing === stop.link.agentId) {
          await stopRepairBrief({ agentId: existing, stop });
          return;
        }
      }
      await baseAgentDoer.stop(stop);
    },
  };
}
