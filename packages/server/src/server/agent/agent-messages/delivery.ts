import type { PromptDispatchDisposition } from "../agent-prompt.js";
import { randomUUID } from "node:crypto";
import type { AgentPromptInput, AgentPromptContentBlock } from "../agent-sdk-types.js";
import { prepareAgentMessage, type AgentPromptSource } from "./envelope.js";

interface Message {
  recipientId: string;
  messageId?: string;
  source: AgentPromptSource;
  prompt: AgentPromptInput;
  sessionMode?: string;
  unarchive?: boolean;
  clearPendingPermissions?: boolean;
  activeTurnBehavior?: "steer" | "interrupt";
  beforeDispatch?: () => void;
  onDispatch?: (disposition: PromptDispatchDisposition) => void;
  /**
   * The sender sends this message again after a daemon restart, as finish subscriptions do. A
   * copy not yet dispatched is refused at shutdown, so the recipient neither gets it twice nor has
   * its turn replaced while the daemon stops.
   */
  replayedAfterRestart?: boolean;
}
interface Receipt {
  status: "queued";
  messageId: string;
  dispatched: Promise<PromptDispatchDisposition>;
}
interface Admitted extends Message {
  receipt: Receipt;
  resolve(disposition: PromptDispatchDisposition): void;
  reject(error: unknown): void;
  /** Admission order, so deferred messages rejoin later ones without reordering. */
  sequence: number;
  /** When delivery was first deferred. */
  deferredSince?: number;
  /** Set once this message has waited for one owner message at a turn boundary. */
  yieldedToOwner?: boolean;
}
/**
 * A deferred batch rechecks on this interval even without a turn-boundary wake, which lets it
 * steer into a turn that has started waiting on background tools.
 */
export const AGENT_MESSAGE_DEFER_RETRY_MS = 30_000;
/** A batch that yielded to the owner queue retries soon, in case that queue cannot start. */
export const AGENT_MESSAGE_OWNER_YIELD_RETRY_MS = 5_000;
/**
 * Past this, a deferred message is delivered the original way, replacing the running turn, so
 * a turn that never ends cannot hide messages from its agent indefinitely.
 */
export const AGENT_MESSAGE_DEFER_LIMIT_MS = 15 * 60_000;
/**
 * "deferred": the running turn could not take the batch and was left alone. "yield_to_owner":
 * the recipient is at a turn boundary with owner messages waiting, which go first.
 * Neither reached the provider, so the batch is redelivered later.
 */
export type AgentMessageDispatchResult = PromptDispatchDisposition | "deferred" | "yield_to_owner";
interface DispatchRequest {
  recipientId: string;
  messageIds: readonly string[];
  prompt: AgentPromptInput;
  activeTurnBehavior: "steer" | "interrupt";
  sessionMode?: string;
  clearPendingPermissions: boolean;
  unarchive: boolean;
  /** Leave a running turn alone when it cannot take the batch; see AgentMessageDispatchResult. */
  deferWhenBusy: boolean;
  /** The batch already waited for one owner message, so it goes next (fair interleaving). */
  yieldedToOwner: boolean;
  onDispatch(disposition: PromptDispatchDisposition): void;
}
interface Dependencies {
  dispatch(request: DispatchRequest): Promise<AgentMessageDispatchResult>;
  onError(error: unknown, request: DispatchRequest): void;
  /**
   * Throws when the recipient would certainly refuse an agent message now, such as a quota
   * pause, so the sender gets the refusal instead of a queued receipt.
   */
  admit?(recipientId: string): void;
  /**
   * Errors that mean the recipient refused the message at admission, such as a quota latch.
   * Only these are reported back to the sender; other failures keep their existing handling.
   */
  isRefusal?(error: unknown): boolean;
  /** Return a cancellation function. Production uses the daemon's event loop. */
  schedule?: (delayMs: number, callback: () => void) => () => void;
  now?: () => number;
}
export interface AgentMessageDelivery {
  enqueue(message: Message): Receipt;
  /** Queued messages and provider dispatches still owned by this recipient. */
  hasPending(recipientId: string): boolean;
  /** Stop admission, flush pending messages, and await provider dispatch acknowledgments. */
  close(): Promise<void>;
  /** Existing completion waits include agent messages admitted before the wait. */
  waitForDispatch(recipientId: string, signal: AbortSignal): Promise<void>;
  /** The recipient reached a turn boundary or changed state: retry its deferred messages now. */
  retry(recipientId: string): void;
  /**
   * Refuse every replayable message not yet dispatched, before its sender stops, so the sender
   * can store it for delivery after restart. Shutdown calls this ahead of finish subscriptions.
   */
  refuseReplayable(reason: Error): void;
}

/** Recipient-owned agent delivery. Human prompts never enter this module. */
export function createAgentMessageDelivery(dependencies: Dependencies): AgentMessageDelivery {
  const schedule =
    dependencies.schedule ??
    ((delayMs, callback) => {
      const timer = setTimeout(callback, delayMs);
      return () => clearTimeout(timer);
    });
  const now = dependencies.now ?? Date.now;
  const pending = new Map<string, { messages: Admitted[]; cancel(): void }>();
  // A message that already waited for a turn boundary; wakes flush it and new traffic never
  // postpones it. Tracked per message so merging with fresh messages cannot drop the state.
  const waited = (message: Admitted) => message.deferredSince !== undefined;
  const holdsWaited = (recipientId: string) =>
    pending.get(recipientId)?.messages.some(waited) ?? false;
  const dispatching = new Map<string, Promise<void>>();
  // Receipts not yet settled, so completion waits cover messages handed back for redelivery.
  const undelivered = new Map<string, Set<Promise<PromptDispatchDisposition>>>();
  // Turn-boundary wakes that arrived while a dispatch was deciding; its deferral retries at once.
  const wokenDuringDispatch = new Set<string>();
  let closed = false;
  let closing: Promise<void> | undefined;
  let sequence = 0;

  /** At shutdown a replayable message not yet dispatched is refused; its sender delivers it after restart. */
  function refuseReplayable(
    messages: Admitted[],
    reason: Error = new Error("Agent message delivery closed; the sender replays it after restart"),
  ): Admitted[] {
    const kept: Admitted[] = [];
    for (const message of messages) {
      if (message.replayedAfterRestart) message.reject(reason);
      else kept.push(message);
    }
    return kept;
  }

  /** Return undelivered messages to the recipient's pending entry, keeping admission order. */
  function defer(recipientId: string, messages: Admitted[], retryMs: number): void {
    const entry = pending.get(recipientId);
    if (entry) {
      // Fresh messages already scheduled a flush; deliver both together and in order. The waited
      // messages keep later steers from resetting that timer.
      entry.messages = [...messages, ...entry.messages].sort((a, b) => a.sequence - b.sequence);
      if (wokenDuringDispatch.delete(recipientId)) flush(recipientId);
      return;
    }
    if (closed) {
      // Shutdown delivers everything else the original way; nothing waits past close.
      const kept = refuseReplayable(messages);
      if (kept.length) dispatch(recipientId, kept);
      return;
    }
    const delay = wokenDuringDispatch.delete(recipientId) ? 0 : retryMs;
    pending.set(recipientId, {
      messages,
      cancel: schedule(delay, () => flush(recipientId)),
    });
  }

  const isSteer = (message: Admitted) => (message.activeTurnBehavior ?? "steer") === "steer";

  /** Split messages, in order, into batches whose send options agree. */
  function groupInOrder(messages: Admitted[]): Admitted[][] {
    const groups: Admitted[][] = [];
    let group: Admitted[] = [];
    let mode: string | undefined;
    for (const message of messages) {
      // Explicitly conflicting send options require separate, ordered dispatches.
      if (
        group.length &&
        ((message.activeTurnBehavior ?? "steer") !== (group[0]!.activeTurnBehavior ?? "steer") ||
          (mode && message.sessionMode && mode !== message.sessionMode))
      ) {
        groups.push(group);
        group = [];
        mode = undefined;
      }
      group.push(message);
      mode ??= message.sessionMode;
    }
    if (group.length) groups.push(group);
    return groups;
  }

  /**
   * Earlier deferred steer messages join a later steer batch so they never fall behind it. An
   * explicit interrupt is not merged and may overtake deferred steers: the sender asked for the
   * running turn to stop, which deferred messages were waiting not to do.
   */
  function absorbDeferred(recipientId: string, messages: Admitted[]): Admitted[] {
    const entry = pending.get(recipientId);
    if (!entry || !isSteer(messages[0]!) || !entry.messages.some(waited)) return messages;
    // Take every pending steer, waited or fresh, so none falls behind this batch. Interrupts
    // stay pending on their own timer.
    const steers = entry.messages.filter(isSteer);
    const rest = entry.messages.filter((message) => !isSteer(message));
    if (rest.length) entry.messages = rest;
    else {
      pending.delete(recipientId);
      entry.cancel();
    }
    return [...steers, ...messages].sort((a, b) => a.sequence - b.sequence);
  }

  function dispatch(recipientId: string, admitted: Admitted[]): void {
    const previous = dispatching.get(recipientId) ?? Promise.resolve();
    const dispatched = previous
      .catch(() => undefined)
      .then(async () => {
        const groups = groupInOrder(absorbDeferred(recipientId, admitted));
        let failure: unknown;
        let held = false;
        for (const group of groups) {
          // Once a steer group waits, later steers wait behind it so none overtakes it.
          if (held && isSteer(group[0]!)) {
            defer(recipientId, group, AGENT_MESSAGE_DEFER_RETRY_MS);
            continue;
          }
          try {
            if (await dispatchNow(recipientId, group)) held = true;
          } catch (error) {
            failure ??= error;
          }
        }
        if (failure) throw failure;
        return undefined;
      });
    dispatching.set(recipientId, dispatched);
    void dispatched
      .finally(() => {
        if (dispatching.get(recipientId) !== dispatched) return;
        dispatching.delete(recipientId);
        wokenDuringDispatch.delete(recipientId);
      })
      .catch(() => undefined);
  }

  /** Returns true when the batch was handed back to wait. */
  async function dispatchNow(recipientId: string, messages: Admitted[]): Promise<boolean> {
    wokenDuringDispatch.delete(recipientId);
    const startedAt = now();
    const deferredSince = Math.min(
      ...messages.map((message) => message.deferredSince ?? startedAt),
    );
    const prompts = messages.map(
      (message) =>
        prepareAgentMessage(message.prompt, message.source, message.receipt.messageId).prompt,
    );
    const prompt: AgentPromptInput = prompts.every((entry) => typeof entry === "string")
      ? prompts.join("\n\n")
      : prompts.flatMap((entry): AgentPromptContentBlock[] =>
          typeof entry === "string" ? [{ type: "text", text: entry }] : entry,
        );
    // Once the provider has the prompt, a later failure (such as the run-start wait timing out)
    // must not tell the sender the message was lost.
    let handedOff = false;
    const request: DispatchRequest = {
      recipientId,
      messageIds: messages.map((message) => message.receipt.messageId),
      prompt,
      activeTurnBehavior: messages[0]!.activeTurnBehavior ?? "steer",
      sessionMode: messages.find((message) => message.sessionMode)?.sessionMode,
      clearPendingPermissions: messages.some((message) => message.clearPendingPermissions),
      unarchive: messages.some((message) => message.unarchive !== false),
      deferWhenBusy:
        !closed &&
        (messages[0]!.activeTurnBehavior ?? "steer") === "steer" &&
        startedAt - deferredSince < AGENT_MESSAGE_DEFER_LIMIT_MS,
      yieldedToOwner: messages.some((message) => message.yieldedToOwner),
      onDispatch: (disposition) => {
        handedOff = true;
        for (const message of messages) {
          try {
            message.onDispatch?.(disposition);
          } catch (error) {
            dependencies.onError(error, request);
          }
        }
      },
    };
    try {
      for (const message of messages) message.beforeDispatch?.();
      const disposition = await dependencies.dispatch(request);
      if (disposition === "deferred" || disposition === "yield_to_owner") {
        for (const message of messages) {
          message.deferredSince ??= startedAt;
          if (disposition === "yield_to_owner") message.yieldedToOwner = true;
        }
        defer(
          recipientId,
          messages,
          disposition === "yield_to_owner"
            ? AGENT_MESSAGE_OWNER_YIELD_RETRY_MS
            : AGENT_MESSAGE_DEFER_RETRY_MS,
        );
        return true;
      }
      for (const message of messages) message.resolve(disposition);
      return false;
    } catch (error) {
      for (const message of messages) message.reject(error);
      dependencies.onError(error, request);
      if (!handedOff) reportRefusal(request, messages, error);
      throw error;
    }
  }

  /**
   * A sender already holds a queued receipt, so a refusal before handoff reaches it as an errored
   * notification from the recipient. Notifications are never reported back, so this cannot loop.
   * Only admission refusals are reported; a provider rejection or restart hold keeps its own path.
   */
  function reportRefusal(request: DispatchRequest, messages: Admitted[], error: unknown): void {
    const { recipientId } = request;
    if (closed || !dependencies.isRefusal?.(error)) return;
    const reason = error instanceof Error ? error.message : String(error);
    for (const message of messages) {
      const { source } = message;
      // A remote sender's id does not name a thread on this daemon.
      if (source.kind !== "agent-message" || source.serverId) continue;
      try {
        api.enqueue({
          recipientId: source.agentId,
          prompt: `Your message ${message.receipt.messageId} was not delivered. ${reason}`,
          source: { kind: "agent-notification", agentId: recipientId, event: "errored" },
          activeTurnBehavior: "steer",
          unarchive: false,
        });
      } catch (reportError) {
        dependencies.onError(reportError, request);
      }
    }
  }

  function flush(recipientId: string): void {
    const entry = pending.get(recipientId);
    if (!entry) return;
    pending.delete(recipientId);
    entry.cancel();
    dispatch(recipientId, entry.messages);
  }

  const api: AgentMessageDelivery = {
    hasPending: (recipientId) => pending.has(recipientId) || dispatching.has(recipientId),
    enqueue(message) {
      if (closed) throw new Error("Agent message delivery is closed");
      if (message.source.kind === "agent-message") dependencies.admit?.(message.recipientId);
      let resolve!: Admitted["resolve"];
      let reject!: Admitted["reject"];
      const dispatched = new Promise<PromptDispatchDisposition>((accepted, failed) => {
        resolve = accepted;
        reject = failed;
      });
      void dispatched.catch(() => undefined);
      const waiting = undelivered.get(message.recipientId) ?? new Set();
      waiting.add(dispatched);
      undelivered.set(message.recipientId, waiting);
      void dispatched
        .catch(() => undefined)
        .finally(() => {
          waiting.delete(dispatched);
          if (!waiting.size && undelivered.get(message.recipientId) === waiting)
            undelivered.delete(message.recipientId);
        });
      sequence += 1;
      const receipt: Receipt = {
        status: "queued",
        messageId: message.messageId ?? randomUUID(),
        dispatched,
      };
      const admitted: Admitted = { ...message, receipt, resolve, reject, sequence };
      const entry = pending.get(message.recipientId);
      if (entry && isSteer(admitted) && entry.messages.some(waited)) {
        // Join the waiting batch without resetting its retry: steady child traffic must not
        // postpone a deferred message indefinitely. Turn-boundary wakes still flush it at once.
        entry.messages.push(admitted);
        return receipt;
      }
      const next = entry ?? { messages: [], cancel: () => {} };
      next.cancel();
      next.messages.push(admitted);
      next.cancel = schedule(2000, () => flush(message.recipientId));
      pending.set(message.recipientId, next);
      return receipt;
    },
    refuseReplayable(reason) {
      for (const [recipientId, entry] of pending) {
        entry.messages = refuseReplayable(entry.messages, reason);
        if (!entry.messages.length) {
          entry.cancel();
          pending.delete(recipientId);
        }
      }
    },
    retry(recipientId) {
      if (holdsWaited(recipientId)) flush(recipientId);
      else if (dispatching.has(recipientId)) wokenDuringDispatch.add(recipientId);
    },
    async waitForDispatch(recipientId, signal) {
      signal.throwIfAborted();
      // Every receipt admitted before the wait, including batches deferred and handed back.
      const admitted = [...(undelivered.get(recipientId) ?? [])];
      let aborted!: () => void;
      const cancellation = new Promise<never>((_resolve, reject) => {
        aborted = () => reject(new DOMException("Wait aborted", "AbortError"));
        signal.addEventListener("abort", aborted, { once: true });
      });
      try {
        await Promise.race([
          Promise.all([dispatching.get(recipientId), ...admitted]),
          cancellation,
        ]);
      } finally {
        signal.removeEventListener("abort", aborted);
      }
    },
    close() {
      if (closing) return closing;
      closed = true;
      for (const [recipientId, entry] of pending) {
        entry.messages = refuseReplayable(entry.messages);
        if (!entry.messages.length) {
          entry.cancel();
          pending.delete(recipientId);
        }
      }
      for (const recipientId of pending.keys()) flush(recipientId);
      // Each failure is reported and rejects its receipts; shutdown still drains other recipients.
      // A dispatch that deferred just before close redelivers at once, so wait for those too.
      closing = (async () => {
        while (dispatching.size || pending.size) {
          for (const recipientId of pending.keys()) flush(recipientId);
          await Promise.allSettled(dispatching.values());
        }
      })();
      return closing;
    },
  };
  return api;
}
