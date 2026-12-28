import type {
  WorktreeStorageRemoveResult,
  WorktreeStorageReport,
} from "@getpaseo/protocol/worktree-storage";
import type pino from "pino";

import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import { KEEP_REASON_TEXT } from "../worktree-storage/examine.js";
import type { MergedWorktrees } from "../worktree-storage/remove-merged.js";
import type { StorageReport } from "../worktree-storage/report.js";

export type SessionWorktreeStorage = Pick<MergedWorktrees, "report" | "removeSelected">;

type StorageRequest = Extract<
  SessionInboundMessage,
  { type: "worktree.storage.report.request" | "worktree.storage.remove.request" }
>;
type Asked<Type extends StorageRequest["type"]> = Extract<StorageRequest, { type: Type }>;

export interface WorktreeStorageSessionOptions {
  storage: SessionWorktreeStorage | null | undefined;
  /** Answers only the connection that asked. */
  reply(message: SessionOutboundMessage): void;
  /** Whether the request comes from the owner's own app. */
  isOwnerApp(): boolean;
  logger: pino.Logger;
}

interface Refusal {
  code: string | null;
  error: string | null;
}

const ANSWERED: Refusal = { code: null, error: null };

function toWireReport(report: StorageReport): WorktreeStorageReport {
  return {
    ...report,
    worktrees: report.worktrees.map((entry) => ({
      ...entry,
      keptReasonText: entry.keptBecause ? KEEP_REASON_TEXT[entry.keptBecause] : null,
    })),
  };
}

/** Owner-only RPC handler for on-demand storage reports and explicitly confirmed worktree removal. */
export class WorktreeStorageSession {
  constructor(private readonly options: WorktreeStorageSessionOptions) {}

  async handle(request: StorageRequest): Promise<void> {
    if (request.type === "worktree.storage.report.request") return this.report(request);
    return this.remove(request);
  }

  private async attempt<Result>(
    what: string,
    refuse: (refusal: Refusal) => void,
    work: (storage: SessionWorktreeStorage) => Promise<Result>,
  ): Promise<Result | null> {
    const { storage, isOwnerApp, logger } = this.options;
    // Refuse before reading anything so non-owner clients learn nothing about local paths.
    if (!isOwnerApp()) {
      refuse({
        code: "owner_only",
        error: "Only your own app can inspect or delete worktree storage on this Host.",
      });
      return null;
    }
    if (!storage) {
      refuse({ code: "refused", error: "Worktree storage cleanup is not available on this Host." });
      return null;
    }
    try {
      return await work(storage);
    } catch (error) {
      logger.warn({ err: error }, what);
      refuse({ code: "failed", error: error instanceof Error ? error.message : String(error) });
      return null;
    }
  }

  private async report(request: Asked<"worktree.storage.report.request">): Promise<void> {
    const { requestId, measure, idleDays } = request;
    const reply = (report: WorktreeStorageReport | null, refusal: Refusal): void =>
      this.options.reply({
        type: "worktree.storage.report.response",
        payload: { requestId, report, ...refusal },
      });
    const result = await this.attempt(
      "Worktree storage report failed",
      (refusal) => reply(null, refusal),
      (storage) => storage.report({ measure, idleDays }),
    );
    if (result) reply(toWireReport(result), ANSWERED);
  }

  private async remove(request: Asked<"worktree.storage.remove.request">): Promise<void> {
    const { requestId, paths, idleDays, acknowledged } = request;
    const reply = (results: WorktreeStorageRemoveResult[], refusal: Refusal): void =>
      this.options.reply({
        type: "worktree.storage.remove.response",
        payload: { requestId, results, ...refusal },
      });
    const outcome = await this.attempt(
      "Selected worktree removal failed",
      (refusal) => reply([], refusal),
      async (storage) => {
        if (acknowledged !== true) {
          return {
            kind: "refused" as const,
            reason: "Explicit owner confirmation is required before deleting selected worktrees.",
          };
        }
        return storage.removeSelected({ paths, idleDays });
      },
    );
    if (!outcome) return;
    if (outcome.kind === "refused") {
      reply([], { code: "refused", error: outcome.reason });
      return;
    }
    reply(outcome.results, ANSWERED);
  }
}
