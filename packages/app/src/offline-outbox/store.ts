import AsyncStorage from "@/storage/app-storage";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { QuestionAnswerSource } from "@getpaseo/protocol/agent-questions";

export const OFFLINE_OUTBOX_STORAGE_KEY = "@vorteo:offline-outbox:v1";
export const MAX_OFFLINE_OUTBOX_ENTRIES = 50;
export const MAX_OFFLINE_OUTBOX_ATTEMPTS = 5;
export const OFFLINE_OUTBOX_TTL_MS = 24 * 60 * 60 * 1_000;

export interface OfflineQuestionAnswerEntry {
  id: string;
  kind: "question_answer";
  serverId: string;
  agentId: string;
  questionId: string;
  answer: string;
  source?: QuestionAnswerSource;
  optionIds?: string[];
  note?: string;
  shownFingerprint?: string;
  draftKey?: string;
  createdAt: number;
  attempts: number;
}

export interface OfflineComposerMessageEntry {
  id: string;
  kind: "composer_message";
  serverId: string;
  agentId: string;
  text: string;
  createdAt: number;
  attempts: number;
}

export type OfflineOutboxEntry = OfflineQuestionAnswerEntry | OfflineComposerMessageEntry;

interface OfflineOutboxState {
  entries: OfflineOutboxEntry[];
  enqueueQuestionAnswer: (
    entry: Omit<OfflineQuestionAnswerEntry, "id" | "kind" | "createdAt" | "attempts">,
    now?: number,
  ) => OfflineQuestionAnswerEntry;
  enqueueComposerMessage: (
    entry: Omit<OfflineComposerMessageEntry, "id" | "kind" | "createdAt" | "attempts">,
    now?: number,
  ) => OfflineComposerMessageEntry;
  removeEntry: (id: string) => void;
  recordAttempt: (id: string) => void;
  pruneExpired: (now?: number) => void;
  clearAll: () => void;
}

function generateEntryId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `offline-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function isEntryExpired(entry: OfflineOutboxEntry, now: number): boolean {
  return (
    entry.attempts >= MAX_OFFLINE_OUTBOX_ATTEMPTS || now - entry.createdAt > OFFLINE_OUTBOX_TTL_MS
  );
}

function capEntries(entries: OfflineOutboxEntry[]): OfflineOutboxEntry[] {
  if (entries.length <= MAX_OFFLINE_OUTBOX_ENTRIES) return entries;
  return entries.slice(entries.length - MAX_OFFLINE_OUTBOX_ENTRIES);
}

export const useOfflineOutboxStore = create<OfflineOutboxState>()(
  persist(
    (set) => ({
      entries: [],
      enqueueQuestionAnswer: (input, now = Date.now()) => {
        const created: OfflineQuestionAnswerEntry = {
          ...input,
          id: generateEntryId(),
          kind: "question_answer",
          createdAt: now,
          attempts: 0,
        };
        set((state) => {
          // Deduplicate by (serverId, agentId, questionId) so repeat taps never double-send.
          const filtered = state.entries.filter(
            (entry) =>
              !isEntryExpired(entry, now) &&
              !(
                entry.kind === "question_answer" &&
                entry.serverId === created.serverId &&
                entry.agentId === created.agentId &&
                entry.questionId === created.questionId
              ),
          );
          return { entries: capEntries([...filtered, created]) };
        });
        return created;
      },
      enqueueComposerMessage: (input, now = Date.now()) => {
        const created: OfflineComposerMessageEntry = {
          ...input,
          id: generateEntryId(),
          kind: "composer_message",
          createdAt: now,
          attempts: 0,
        };
        set((state) => {
          const active = state.entries.filter((entry) => !isEntryExpired(entry, now));
          return { entries: capEntries([...active, created]) };
        });
        return created;
      },
      removeEntry: (id) => {
        set((state) => {
          const next = state.entries.filter((entry) => entry.id !== id);
          return next.length === state.entries.length ? state : { entries: next };
        });
      },
      recordAttempt: (id) => {
        set((state) => ({
          entries: state.entries
            .map((entry) => (entry.id === id ? { ...entry, attempts: entry.attempts + 1 } : entry))
            .filter((entry) => entry.attempts < MAX_OFFLINE_OUTBOX_ATTEMPTS),
        }));
      },
      pruneExpired: (now = Date.now()) => {
        set((state) => {
          const next = state.entries.filter((entry) => !isEntryExpired(entry, now));
          return next.length === state.entries.length ? state : { entries: next };
        });
      },
      clearAll: () => set({ entries: [] }),
    }),
    {
      name: OFFLINE_OUTBOX_STORAGE_KEY,
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (state) => ({ entries: state.entries }),
    },
  ),
);

export function listOfflineEntriesForServer(
  serverId: string,
  entries: readonly OfflineOutboxEntry[] = useOfflineOutboxStore.getState().entries,
): OfflineOutboxEntry[] {
  return entries.filter((entry) => entry.serverId === serverId);
}

export function selectOfflineOutboxCountForAgent(
  serverId: string,
  agentId: string,
): (state: OfflineOutboxState) => number {
  return (state) =>
    state.entries.filter((entry) => entry.serverId === serverId && entry.agentId === agentId)
      .length;
}
