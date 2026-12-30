import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { questionFingerprint, type AgentQuestion } from "@getpaseo/protocol/agent-questions";
import { useHeldAnswerStore } from "@/open-questions/held-answers";
import { useSessionStore, type Agent } from "@/stores/session-store";
import {
  cancelOfflineOutboxRetry,
  cancelOfflineQuestionAnswer,
  flushOfflineOutboxForServer,
  type OfflineOutboxClient,
} from "./flush";
import {
  MAX_OFFLINE_OUTBOX_ENTRIES,
  OFFLINE_OUTBOX_TTL_MS,
  OfflineOutboxFullError,
  listOfflineEntriesForServer,
  listPendingOfflineEntriesForServer,
  useOfflineOutboxStore,
} from "./store";

function makeQuestion(overrides: Partial<AgentQuestion> = {}): AgentQuestion {
  return {
    id: "q-1",
    question: "Ship to M2 now?",
    why: "Confirms rollout timing.",
    recommendedDefault: "Yes",
    status: "open",
    askedAt: "2026-12-29T10:00:00.000Z",
    askedBy: "agent-1",
    input: {
      kind: "choice",
      options: [
        { id: "yes", label: "Yes" },
        { id: "no", label: "No" },
      ],
    },
    ...overrides,
  };
}

function makeAgent(
  id: string,
  questions: AgentQuestion[] = [],
  overrides: Partial<Agent> = {},
): Agent {
  return {
    id,
    serverId: "srv-1",
    provider: "codex",
    status: "idle",
    cwd: "/repo",
    createdAt: new Date("2026-12-29T10:00:00.000Z"),
    updatedAt: new Date("2026-12-29T10:00:00.000Z"),
    questions,
    ...overrides,
  } as Agent;
}

describe("offline-outbox", () => {
  beforeEach(() => {
    cancelOfflineOutboxRetry("srv-1");
    cancelOfflineOutboxRetry("srv-2");
    useOfflineOutboxStore.getState().clearAll();
    useHeldAnswerStore.setState({ held: new Map(), unsaved: new Map() });
    useSessionStore.getState().clearSession("srv-1");
    useSessionStore.getState().clearSession("srv-2");
    useSessionStore.getState().initializeSession("srv-1", null);
    useSessionStore.getState().initializeSession("srv-2", null);
  });

  afterEach(() => {
    vi.useRealTimers();
    cancelOfflineOutboxRetry("srv-1");
    cancelOfflineOutboxRetry("srv-2");
  });

  it("deduplicates repeat offline answers for the same question and refuses silently dropping at the 50-entry cap", () => {
    const store = useOfflineOutboxStore.getState();
    store.enqueueQuestionAnswer({
      serverId: "srv-1",
      agentId: "agent-1",
      questionId: "q-1",
      answer: "No",
      optionIds: ["no"],
    });
    store.enqueueQuestionAnswer({
      serverId: "srv-1",
      agentId: "agent-1",
      questionId: "q-1",
      answer: "Yes",
      optionIds: ["yes"],
    });
    expect(listOfflineEntriesForServer("srv-1")).toHaveLength(1);
    expect(listOfflineEntriesForServer("srv-1")[0]).toMatchObject({
      kind: "question_answer",
      answer: "Yes",
      status: "pending",
    });

    for (let i = 0; i < MAX_OFFLINE_OUTBOX_ENTRIES - 1; i += 1) {
      store.enqueueComposerMessage({
        serverId: "srv-1",
        agentId: "agent-1",
        text: `message-${i}`,
      });
    }
    expect(useOfflineOutboxStore.getState().entries).toHaveLength(MAX_OFFLINE_OUTBOX_ENTRIES);
    expect(() =>
      store.enqueueComposerMessage({
        serverId: "srv-1",
        agentId: "agent-1",
        text: "overflow-message",
      }),
    ).toThrow(OfflineOutboxFullError);
    // All 50 existing waiting entries survive intact.
    expect(useOfflineOutboxStore.getState().entries).toHaveLength(MAX_OFFLINE_OUTBOX_ENTRIES);
  });

  it("marks entries older than 24h as failed instead of silently deleting text", () => {
    const baseNow = 1_700_000_000_000;
    const entry = useOfflineOutboxStore.getState().enqueueComposerMessage(
      {
        serverId: "srv-1",
        agentId: "agent-1",
        text: "Do not silently drop my note",
      },
      baseNow,
    );
    useOfflineOutboxStore.getState().markExpiredEntries(baseNow + OFFLINE_OUTBOX_TTL_MS + 1);

    const remaining = listOfflineEntriesForServer("srv-1");
    expect(remaining).toHaveLength(1);
    expect(remaining[0]).toMatchObject({
      id: entry.id,
      text: "Do not silently drop my note",
      status: "failed",
    });
    expect(remaining[0]?.failureReason).toContain("24 hours");
    expect(listPendingOfflineEntriesForServer("srv-1")).toHaveLength(0);
  });

  it("flushes question answers before composer messages and sends non-interrupting steer behavior", async () => {
    const question = makeQuestion({ id: "q-1" });
    const fingerprint = questionFingerprint(question);
    useSessionStore
      .getState()
      .setAgents("srv-1", new Map([["agent-1", makeAgent("agent-1", [question])]]));

    const store = useOfflineOutboxStore.getState();
    const msgEntry = store.enqueueComposerMessage({
      id: "client-msg-42",
      serverId: "srv-1",
      agentId: "agent-1",
      text: "Follow up message",
    });
    store.enqueueQuestionAnswer({
      serverId: "srv-1",
      agentId: "agent-1",
      questionId: "q-1",
      answer: "Yes",
      optionIds: ["yes"],
      shownFingerprint: fingerprint,
    });

    const callOrder: string[] = [];
    const client: OfflineOutboxClient = {
      answerAgentQuestion: vi.fn(async () => {
        callOrder.push("answer");
        return [{ ...question, status: "answered" as const, answer: "Yes" }];
      }),
      sendAgentMessage: vi.fn(async () => {
        callOrder.push("message");
        return {};
      }),
    };

    const result = await flushOfflineOutboxForServer({
      serverId: "srv-1",
      client,
      isOnline: () => true,
    });

    expect(result).toEqual({ sent: 2, dropped: 0, deferred: 0 });
    expect(callOrder).toEqual(["answer", "message"]);
    expect(client.sendAgentMessage).toHaveBeenCalledWith("agent-1", "Follow up message", {
      messageId: msgEntry.id,
      activeTurnBehavior: "steer",
    });
    expect(listOfflineEntriesForServer("srv-1")).toHaveLength(0);
  });

  it("carries the exact same clientMessageId into the outbox and replay after a lost live answer", async () => {
    const { submitAgentInput } = await import("@/composer/submit");
    let attemptedClientMessageId: string | undefined;
    const submitMessage = vi.fn(
      async (input: { message: string; attachments: never[]; clientMessageId?: string }) => {
        attemptedClientMessageId = input.clientMessageId;
        throw new Error("Transport not connected");
      },
    );

    const submitResult = await submitAgentInput({
      message: "Deploy once green",
      attachments: [],
      isAgentRunning: false,
      canSubmit: true,
      isHostOffline: false,
      queueMessage: vi.fn(),
      queueOfflineMessage: ({ message, clientMessageId }) => {
        useOfflineOutboxStore.getState().enqueueComposerMessage({
          id: clientMessageId,
          serverId: "srv-1",
          agentId: "agent-1",
          text: message,
        });
      },
      submitMessage,
      clearDraft: vi.fn(),
      setUserInput: vi.fn(),
      setAttachments: vi.fn(),
      setSendError: vi.fn(),
      reportConnectionError: vi.fn(),
      setIsProcessing: vi.fn(),
    });

    expect(submitResult).toBe("queued");
    expect(attemptedClientMessageId).toBeTruthy();
    const queued = listOfflineEntriesForServer("srv-1");
    expect(queued).toHaveLength(1);
    expect(queued[0]?.id).toBe(attemptedClientMessageId);

    const client: OfflineOutboxClient = {
      answerAgentQuestion: vi.fn(async () => []),
      sendAgentMessage: vi.fn(async () => ({})),
    };
    const flush = await flushOfflineOutboxForServer({
      serverId: "srv-1",
      client,
      isOnline: () => true,
    });
    expect(flush).toEqual({ sent: 1, dropped: 0, deferred: 0 });
    expect(client.sendAgentMessage).toHaveBeenCalledWith("agent-1", "Deploy once green", {
      messageId: attemptedClientMessageId,
      activeTurnBehavior: "steer",
    });
  });

  it("queues a delayed message into the shared message queue when the thread is running at flush time", async () => {
    useSessionStore
      .getState()
      .setAgents("srv-1", new Map([["agent-1", makeAgent("agent-1", [], { status: "running" })]]));

    const entry = useOfflineOutboxStore.getState().enqueueComposerMessage({
      id: "msg-running-1",
      serverId: "srv-1",
      agentId: "agent-1",
      text: "Check logs when this turn finishes",
    });

    const enqueueRunningMessage = vi.fn(async () => {});
    const client: OfflineOutboxClient = {
      answerAgentQuestion: vi.fn(async () => []),
      sendAgentMessage: vi.fn(async () => ({})),
    };

    const result = await flushOfflineOutboxForServer({
      serverId: "srv-1",
      client,
      isOnline: () => true,
      enqueueRunningMessage,
    });

    expect(result).toEqual({ sent: 1, dropped: 0, deferred: 0 });
    expect(client.sendAgentMessage).not.toHaveBeenCalled();
    expect(enqueueRunningMessage).toHaveBeenCalledWith({
      serverId: "srv-1",
      agentId: "agent-1",
      cwd: "/repo",
      text: "Check logs when this turn finishes",
      messageId: entry.id,
    });
    expect(listOfflineEntriesForServer("srv-1")).toHaveLength(0);
  });

  it("keeps a message pending for retry when the Host rejects with a restart hold", async () => {
    const entry = useOfflineOutboxStore.getState().enqueueComposerMessage({
      serverId: "srv-1",
      agentId: "agent-1",
      text: "Retry after restart hold clears",
    });

    const client: OfflineOutboxClient = {
      answerAgentQuestion: vi.fn(async () => []),
      sendAgentMessage: vi.fn(async () => {
        throw new Error("A restart is waiting for current turns to finish.");
      }),
    };

    const result = await flushOfflineOutboxForServer({
      serverId: "srv-1",
      client,
      isOnline: () => true,
    });

    expect(result).toEqual({ sent: 0, dropped: 0, deferred: 1 });
    const entries = listOfflineEntriesForServer("srv-1");
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: entry.id,
      text: "Retry after restart hold clears",
      status: "pending",
    });
  });

  it("preserves a refused message as failed with its text and refusal reason instead of deleting it", async () => {
    const entry = useOfflineOutboxStore.getState().enqueueComposerMessage({
      serverId: "srv-1",
      agentId: "agent-1",
      text: "Important paragraph that must never vanish",
    });

    const client: OfflineOutboxClient = {
      answerAgentQuestion: vi.fn(async () => []),
      sendAgentMessage: vi.fn(async () => {
        throw new Error("Thread is archived and cannot accept new messages.");
      }),
    };

    const result = await flushOfflineOutboxForServer({
      serverId: "srv-1",
      client,
      isOnline: () => true,
    });

    expect(result).toEqual({ sent: 0, dropped: 1, deferred: 0 });
    const entries = listOfflineEntriesForServer("srv-1");
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: entry.id,
      text: "Important paragraph that must never vanish",
      status: "failed",
      failureReason: "Thread is archived and cannot accept new messages.",
    });
  });

  it("surfaces a visible failed notice when a queued question answer was rewritten or closed while offline", async () => {
    const rewritten = makeQuestion({ id: "q-rewritten", question: "Completely new question?" });
    const closed = makeQuestion({ id: "q-closed", status: "answered", answer: "From desktop" });
    useSessionStore
      .getState()
      .setAgents("srv-1", new Map([["agent-1", makeAgent("agent-1", [rewritten, closed])]]));

    const store = useOfflineOutboxStore.getState();
    store.enqueueQuestionAnswer({
      serverId: "srv-1",
      agentId: "agent-1",
      questionId: "q-rewritten",
      answer: "Old answer",
      shownFingerprint: "stale-fingerprint",
    });
    store.enqueueQuestionAnswer({
      serverId: "srv-1",
      agentId: "agent-1",
      questionId: "q-closed",
      answer: "Mobile answer",
      shownFingerprint: questionFingerprint(closed),
    });

    const client: OfflineOutboxClient = {
      answerAgentQuestion: vi.fn(async () => []),
      sendAgentMessage: vi.fn(async () => ({})),
    };

    const result = await flushOfflineOutboxForServer({
      serverId: "srv-1",
      client,
      isOnline: () => true,
    });

    expect(result).toEqual({ sent: 0, dropped: 2, deferred: 0 });
    expect(client.answerAgentQuestion).not.toHaveBeenCalled();
    const notices = listOfflineEntriesForServer("srv-1");
    expect(notices).toHaveLength(2);
    expect(notices.every((item) => item.status === "failed" && Boolean(item.failureReason))).toBe(
      true,
    );
  });

  it("cancelling a queued offline question answer re-opens the question and clears the held answer", async () => {
    const open = makeQuestion({ id: "q-cancel" });
    useSessionStore
      .getState()
      .setAgents("srv-1", new Map([["agent-1", makeAgent("agent-1", [open])]]));
    const { queueOfflineQuestionAnswer } = await import("@/open-questions/send-answer");
    await queueOfflineQuestionAnswer(
      { serverId: "srv-1", agentId: "agent-1", onFailed: vi.fn() },
      { questionId: open.id, answer: "Yes", optionIds: ["yes"], source: "option" },
    );

    const queued = listOfflineEntriesForServer("srv-1")[0];
    expect(queued?.kind).toBe("question_answer");
    expect(
      useSessionStore.getState().sessions["srv-1"]?.agents.get("agent-1")?.questions?.[0]?.status,
    ).toBe("answered");

    if (queued?.kind === "question_answer") {
      cancelOfflineQuestionAnswer(queued);
    }

    expect(listOfflineEntriesForServer("srv-1")).toHaveLength(0);
    expect(
      useSessionStore.getState().sessions["srv-1"]?.agents.get("agent-1")?.questions?.[0]?.status,
    ).toBe("open");
  });

  it("automatically retries a deferred message while the Host stays online (e.g. request_timeout)", async () => {
    vi.useFakeTimers();
    useOfflineOutboxStore.getState().enqueueComposerMessage({
      id: "msg-timeout-1",
      serverId: "srv-1",
      agentId: "agent-1",
      text: "Timed out while online",
    });

    let calls = 0;
    const client: OfflineOutboxClient = {
      answerAgentQuestion: vi.fn(async () => []),
      sendAgentMessage: vi.fn(async () => {
        calls += 1;
        if (calls === 1) {
          const timeoutError = Object.assign(new Error("Request timed out"), {
            code: "request_timeout",
          });
          throw timeoutError;
        }
        return {};
      }),
    };

    const first = await flushOfflineOutboxForServer({
      serverId: "srv-1",
      client,
      isOnline: () => true,
    });
    expect(first).toEqual({ sent: 0, dropped: 0, deferred: 1 });
    expect(listPendingOfflineEntriesForServer("srv-1")).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(3_100);
    expect(calls).toBe(2);
    expect(listOfflineEntriesForServer("srv-1")).toHaveLength(0);
  });

  it("clears entries on removeHost and moves entries on reconcileServerId", () => {
    const store = useOfflineOutboxStore.getState();
    store.enqueueComposerMessage({ serverId: "srv-1", agentId: "agent-1", text: "keep-moving" });
    store.enqueueComposerMessage({ serverId: "srv-2", agentId: "agent-2", text: "other-host" });

    store.rekeyServerEntries("srv-1", "srv-canonical");
    expect(listOfflineEntriesForServer("srv-1")).toHaveLength(0);
    expect(listOfflineEntriesForServer("srv-canonical")).toHaveLength(1);

    store.clearServerEntries("srv-canonical");
    expect(listOfflineEntriesForServer("srv-canonical")).toHaveLength(0);
    expect(listOfflineEntriesForServer("srv-2")).toHaveLength(1);
  });
});
