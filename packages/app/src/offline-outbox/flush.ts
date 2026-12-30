import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { questionFingerprint, type AgentQuestion } from "@getpaseo/protocol/agent-questions";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { clearQuestionDraftAttachments } from "@/open-questions/drafts";
import { confirmAnswer } from "@/open-questions/give-answer";
import {
  findQuestion,
  heldAnswerKey,
  hostQuestionLists,
  setHeldAnswer,
  withQuestion,
} from "@/open-questions/held-answers";
import { classifyHostError, isConnectionError } from "@/utils/error-messages";
import {
  listOfflineEntriesForServer,
  useOfflineOutboxStore,
  type OfflineComposerMessageEntry,
  type OfflineQuestionAnswerEntry,
} from "./store";

export type OfflineOutboxClient = Pick<DaemonClient, "answerAgentQuestion" | "sendAgentMessage">;

export interface FlushOfflineOutboxResult {
  sent: number;
  dropped: number;
  deferred: number;
}

const activeFlushesByServer = new Map<string, Promise<FlushOfflineOutboxResult>>();

function isTransientNetworkFailure(error: unknown): boolean {
  return (
    isConnectionError(error) ||
    (error instanceof Error && isConnectionError(error.cause)) ||
    classifyHostError(error) !== "other"
  );
}

function updateThreadQuestions(
  serverId: string,
  agentId: string,
  change: (agent: Agent) => Agent,
): void {
  const swap = (current: Map<string, Agent>) => {
    const agent = current.get(agentId);
    const updated = agent ? change(agent) : undefined;
    if (!updated || updated === agent) return current;
    return new Map(current).set(agentId, updated);
  };
  const store = useSessionStore.getState();
  store.setAgents(serverId, swap);
  store.setAgentDetails(serverId, swap);
}

function readCurrentQuestion(
  serverId: string,
  agentId: string,
  questionId: string,
): AgentQuestion | undefined {
  const session = useSessionStore.getState().sessions[serverId];
  const agent = session?.agentDetails.get(agentId) ?? session?.agents.get(agentId);
  if (!agent) return undefined;
  return findQuestion(hostQuestionLists(serverId, agentId, agent), questionId);
}

function settleHeldQuestion(
  serverId: string,
  agentId: string,
  questionId: string,
  saved: AgentQuestion | null | undefined,
): void {
  confirmAnswer(
    {
      serverId,
      agentId,
      show: (id, version, instead) =>
        updateThreadQuestions(serverId, agentId, (thread) =>
          !instead || findQuestion(thread, id) === (instead.of ?? undefined)
            ? withQuestion(thread, id, version)
            : thread,
        ),
    },
    questionId,
    saved,
  );
}

async function flushQuestionAnswer(
  entry: OfflineQuestionAnswerEntry,
  client: OfflineOutboxClient,
): Promise<"sent" | "dropped" | "deferred"> {
  const store = useOfflineOutboxStore.getState();
  const current = readCurrentQuestion(entry.serverId, entry.agentId, entry.questionId);
  if (current && current.status !== "open") {
    // Question was already closed on the Host (for example from another device).
    settleHeldQuestion(entry.serverId, entry.agentId, entry.questionId, current);
    store.removeEntry(entry.id);
    return "dropped";
  }
  if (
    current &&
    entry.shownFingerprint &&
    questionFingerprint(current) !== entry.shownFingerprint
  ) {
    // Question wording or options changed while offline; do not send a stale answer.
    setHeldAnswer(heldAnswerKey(entry.serverId, entry.agentId, entry.questionId), null);
    updateThreadQuestions(entry.serverId, entry.agentId, (thread) =>
      withQuestion(thread, entry.questionId, current),
    );
    store.removeEntry(entry.id);
    return "dropped";
  }
  try {
    const questions = await client.answerAgentQuestion(
      entry.agentId,
      entry.questionId,
      entry.answer,
      {
        ...(entry.source ? { source: entry.source } : {}),
        ...(entry.optionIds?.length ? { optionIds: entry.optionIds } : {}),
        ...(entry.note ? { note: entry.note } : {}),
        ...(entry.shownFingerprint ? { shownFingerprint: entry.shownFingerprint } : {}),
      },
    );
    const saved = questions.find((item) => item.id === entry.questionId && item.status !== "open");
    settleHeldQuestion(entry.serverId, entry.agentId, entry.questionId, saved);
    if (entry.draftKey) clearQuestionDraftAttachments(entry.draftKey);
    store.removeEntry(entry.id);
    return "sent";
  } catch (error) {
    if (isTransientNetworkFailure(error)) {
      return "deferred";
    }
    // Host definitively refused the answer (deleted thread, rewritten question, etc.).
    setHeldAnswer(heldAnswerKey(entry.serverId, entry.agentId, entry.questionId), null);
    store.removeEntry(entry.id);
    return "dropped";
  }
}

async function flushComposerMessage(
  entry: OfflineComposerMessageEntry,
  client: OfflineOutboxClient,
): Promise<"sent" | "dropped" | "deferred"> {
  const store = useOfflineOutboxStore.getState();
  try {
    await client.sendAgentMessage(entry.agentId, entry.text, { messageId: entry.id });
    store.removeEntry(entry.id);
    return "sent";
  } catch (error) {
    if (isTransientNetworkFailure(error)) {
      return "deferred";
    }
    store.recordAttempt(entry.id);
    store.removeEntry(entry.id);
    return "dropped";
  }
}

/**
 * Replays persisted offline question answers and composer messages for a host once it is online.
 * Single-flight per host; pauses cleanly if the connection drops mid-flush so nothing is lost.
 */
export function flushOfflineOutboxForServer(input: {
  serverId: string;
  client: OfflineOutboxClient;
  isOnline: () => boolean;
  now?: () => number;
}): Promise<FlushOfflineOutboxResult> {
  const existing = activeFlushesByServer.get(input.serverId);
  if (existing) return existing;

  const run = (async (): Promise<FlushOfflineOutboxResult> => {
    const now = input.now ? input.now() : Date.now();
    useOfflineOutboxStore.getState().pruneExpired(now);
    const pending = listOfflineEntriesForServer(input.serverId);
    if (pending.length === 0) {
      return { sent: 0, dropped: 0, deferred: 0 };
    }
    // Replay question answers before ordinary chat messages so blocked threads unblock first.
    const ordered = [
      ...pending.filter(
        (entry): entry is OfflineQuestionAnswerEntry => entry.kind === "question_answer",
      ),
      ...pending.filter(
        (entry): entry is OfflineComposerMessageEntry => entry.kind === "composer_message",
      ),
    ];
    let sent = 0;
    let dropped = 0;
    let deferred = 0;
    for (let index = 0; index < ordered.length; index += 1) {
      if (!input.isOnline()) {
        deferred += ordered.length - index;
        break;
      }
      const entry = ordered[index];
      const outcome =
        entry.kind === "question_answer"
          ? await flushQuestionAnswer(entry, input.client)
          : await flushComposerMessage(entry, input.client);
      if (outcome === "sent") {
        sent += 1;
      } else if (outcome === "dropped") {
        dropped += 1;
      } else {
        deferred += ordered.length - index;
        break;
      }
    }
    return { sent, dropped, deferred };
  })().finally(() => {
    if (activeFlushesByServer.get(input.serverId) === run) {
      activeFlushesByServer.delete(input.serverId);
    }
  });

  activeFlushesByServer.set(input.serverId, run);
  return run;
}
