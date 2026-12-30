import { beforeEach, describe, expect, it, vi } from "vitest";
import { questionFingerprint, type AgentQuestion } from "@getpaseo/protocol/agent-questions";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { useHeldAnswerStore } from "@/open-questions/held-answers";
import {
  listOfflineEntriesForServer,
  MAX_OFFLINE_OUTBOX_ENTRIES,
  OFFLINE_OUTBOX_TTL_MS,
  useOfflineOutboxStore,
} from "./store";
import { flushOfflineOutboxForServer, type OfflineOutboxClient } from "./flush";

function makeQuestion(overrides: Partial<AgentQuestion> = {}): AgentQuestion {
  return {
    id: "q-1",
    question: "Ship Phase 2?",
    why: "Confirm before rollout.",
    recommendedDefault: "Yes",
    blocks: [],
    input: { kind: "confirm" },
    askedAt: "2026-12-29T20:00:00.000Z",
    askedSeq: 1,
    askedEpoch: "epoch-1",
    askedBy: "agent-1",
    status: "open",
    audience: "owner",
    ...overrides,
  };
}

function makeAgent(id: string, questions: AgentQuestion[] = []): Agent {
  return {
    serverId: "srv-1",
    id,
    provider: "codex",
    status: "idle",
    createdAt: new Date("2026-12-29T19:00:00.000Z"),
    updatedAt: new Date("2026-12-29T20:00:00.000Z"),
    cwd: "/tmp/repo",
    title: `Thread ${id}`,
    questions,
  } as Agent;
}

describe("offline outbox store and reconnect flush", () => {
  beforeEach(() => {
    useOfflineOutboxStore.getState().clearAll();
    useHeldAnswerStore.setState({ held: new Map(), unsaved: new Map() });
    useSessionStore.setState({ sessions: {} });
    useSessionStore.getState().initializeSession("srv-1", null);
  });

  it("deduplicates question answers by thread and question ID, preserves FIFO messages, and enforces cap/TTL", () => {
    const store = useOfflineOutboxStore.getState();
    const now = 1_000_000;
    store.enqueueQuestionAnswer(
      { serverId: "srv-1", agentId: "a1", questionId: "q1", answer: "First" },
      now,
    );
    store.enqueueQuestionAnswer(
      { serverId: "srv-1", agentId: "a1", questionId: "q1", answer: "Updated" },
      now + 10,
    );
    const items = listOfflineEntriesForServer("srv-1");
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "question_answer", answer: "Updated" });

    // Expired entries are pruned on enqueue/pruneExpired.
    store.pruneExpired(now + OFFLINE_OUTBOX_TTL_MS + 100);
    expect(listOfflineEntriesForServer("srv-1")).toHaveLength(0);

    // Enforces MAX_OFFLINE_OUTBOX_ENTRIES cap keeping newest entries.
    for (let index = 0; index < MAX_OFFLINE_OUTBOX_ENTRIES + 5; index += 1) {
      store.enqueueComposerMessage(
        { serverId: "srv-1", agentId: "a1", text: `msg-${index}` },
        now + index,
      );
    }
    const capped = listOfflineEntriesForServer("srv-1");
    expect(capped).toHaveLength(MAX_OFFLINE_OUTBOX_ENTRIES);
    expect(capped[0]).toMatchObject({ text: "msg-5" });
    expect(capped.at(-1)).toMatchObject({ text: `msg-${MAX_OFFLINE_OUTBOX_ENTRIES + 4}` });
  });

  it("flushes question answers before composer messages with idempotent messageId", async () => {
    const question = makeQuestion({ id: "q-1" });
    const fingerprint = questionFingerprint(question);
    useSessionStore
      .getState()
      .setAgents("srv-1", new Map([["agent-1", makeAgent("agent-1", [question])]]));

    const store = useOfflineOutboxStore.getState();
    const msgEntry = store.enqueueComposerMessage({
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
    });
    expect(listOfflineEntriesForServer("srv-1")).toHaveLength(0);
  });

  it("drops stale offline answers when the question was rewritten or already closed while offline", async () => {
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
    expect(listOfflineEntriesForServer("srv-1")).toHaveLength(0);
  });

  it("pauses flush and preserves queued entries if the connection drops mid-replay", async () => {
    const store = useOfflineOutboxStore.getState();
    store.enqueueComposerMessage({ serverId: "srv-1", agentId: "agent-1", text: "first" });
    store.enqueueComposerMessage({ serverId: "srv-1", agentId: "agent-1", text: "second" });

    const client: OfflineOutboxClient = {
      answerAgentQuestion: vi.fn(async () => []),
      sendAgentMessage: vi.fn(async () => {
        throw new Error("Transport not connected");
      }),
    };

    const result = await flushOfflineOutboxForServer({
      serverId: "srv-1",
      client,
      isOnline: () => true,
    });

    expect(result).toEqual({ sent: 0, dropped: 0, deferred: 2 });
    expect(listOfflineEntriesForServer("srv-1")).toHaveLength(2);
  });

  it("queues a plain-text question answer optimistically when offline and delivers it on reconnect", async () => {
    const open = makeQuestion({ id: "q-offline" });
    useSessionStore
      .getState()
      .setAgents("srv-1", new Map([["agent-1", makeAgent("agent-1", [open])]]));
    const { queueOfflineQuestionAnswer } = await import("@/open-questions/send-answer");
    const onFailed = vi.fn();
    await queueOfflineQuestionAnswer(
      { serverId: "srv-1", agentId: "agent-1", onFailed },
      { questionId: open.id, answer: "Yes", optionIds: ["yes"], source: "option" },
    );

    expect(onFailed).not.toHaveBeenCalled();
    expect(
      useSessionStore.getState().sessions["srv-1"]?.agents.get("agent-1")?.questions?.[0],
    ).toMatchObject({
      status: "answered",
      answer: "Yes",
    });
    expect(listOfflineEntriesForServer("srv-1")).toHaveLength(1);

    const client: OfflineOutboxClient = {
      answerAgentQuestion: vi.fn(async () => [
        { ...open, status: "answered" as const, answer: "Yes" },
      ]),
      sendAgentMessage: vi.fn(async () => ({})),
    };
    const flush = await flushOfflineOutboxForServer({
      serverId: "srv-1",
      client,
      isOnline: () => true,
    });
    expect(flush).toEqual({ sent: 1, dropped: 0, deferred: 0 });
    expect(client.answerAgentQuestion).toHaveBeenCalledTimes(1);
    expect(listOfflineEntriesForServer("srv-1")).toHaveLength(0);
  });

  it("queues a plain-text composer message when submitAgentInput runs while offline", async () => {
    const { submitAgentInput } = await import("@/composer/submit");
    const submitMessage = vi.fn(async () => {});
    const result = await submitAgentInput({
      message: "Check M2 heap once back online",
      attachments: [],
      isAgentRunning: false,
      canSubmit: true,
      isHostOffline: true,
      queueMessage: vi.fn(),
      queueOfflineMessage: ({ message }) => {
        useOfflineOutboxStore.getState().enqueueComposerMessage({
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

    expect(result).toBe("queued");
    expect(submitMessage).not.toHaveBeenCalled();
    expect(listOfflineEntriesForServer("srv-1")).toHaveLength(1);
    expect(listOfflineEntriesForServer("srv-1")[0]).toMatchObject({
      kind: "composer_message",
      text: "Check M2 heap once back online",
    });
  });
});
