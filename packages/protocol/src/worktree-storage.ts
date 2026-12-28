import { z } from "zod";

/**
 * Manual worktree storage inspection and owner-selected removal, gated on
 * `server_info.features.worktreeStorage` and restricted to the owner's own app.
 *
 * Keep-reason codes and error codes stay open strings so an older app never rejects
 * a report from a newer Host that introduces an additional reason.
 */

export const WorktreeStorageFileTotalSchema = z.object({
  files: z.number(),
  bytes: z.number(),
});
export type WorktreeStorageFileTotal = z.infer<typeof WorktreeStorageFileTotalSchema>;

export const WorktreeStorageDiskUseSchema = z.object({
  files: z.number(),
  bytes: z.number(),
});
export type WorktreeStorageDiskUse = z.infer<typeof WorktreeStorageDiskUseSchema>;

export const WorktreeStorageThreadSchema = z.object({
  id: z.string(),
  title: z.string().nullable(),
  listed: z.boolean(),
  unfinished: z.boolean(),
});
export type WorktreeStorageThread = z.infer<typeof WorktreeStorageThreadSchema>;

export const WorktreeStorageEntrySchema = z.object({
  path: z.string(),
  repository: z.string(),
  branch: z.string().nullable(),
  clean: z.boolean().nullable(),
  merged: z.boolean().nullable(),
  lastUsedAt: z.string().nullable(),
  threads: z.array(WorktreeStorageThreadSchema),
  /** Null when the worktree passes every safety rule and can be removed now. */
  keptBecause: z.string().nullable(),
  /** Plain-language explanation for `keptBecause`, or null when removable. */
  keptReasonText: z.string().nullable(),
  own: WorktreeStorageDiskUseSchema.nullable(),
  installed: WorktreeStorageDiskUseSchema.nullable(),
});
export type WorktreeStorageEntry = z.infer<typeof WorktreeStorageEntrySchema>;

export const WorktreeStorageThreadFilesSchema = z.object({
  id: z.string(),
  title: z.string().nullable(),
  listed: z.boolean(),
  conversationBytes: z.number(),
  runOutputBytes: z.number(),
});
export type WorktreeStorageThreadFiles = z.infer<typeof WorktreeStorageThreadFilesSchema>;

export const WorktreeStorageSavedFilesSchema = z.object({
  conversations: z.object({
    listedThreads: WorktreeStorageFileTotalSchema,
    archivedThreads: WorktreeStorageFileTotalSchema,
    noThread: WorktreeStorageFileTotalSchema,
  }),
  runOutput: WorktreeStorageFileTotalSchema,
  threads: z.array(WorktreeStorageThreadFilesSchema),
});
export type WorktreeStorageSavedFiles = z.infer<typeof WorktreeStorageSavedFilesSchema>;

export const WorktreeStorageReportSchema = z.object({
  madeAt: z.string(),
  idleDays: z.number(),
  stoppedEarly: z.boolean(),
  worktrees: z.array(WorktreeStorageEntrySchema),
  notLookedAt: z.array(z.string()),
  unreadableRepositories: z.array(z.string()),
  damagedThreadRecords: z.number(),
  sizes: z
    .object({
      worktreesMeasured: z.number(),
      own: WorktreeStorageFileTotalSchema,
      installed: WorktreeStorageFileTotalSchema,
    })
    .nullable(),
  savedFiles: WorktreeStorageSavedFilesSchema.nullable(),
});
export type WorktreeStorageReport = z.infer<typeof WorktreeStorageReportSchema>;

const refusal = { code: z.string().nullable(), error: z.string().nullable() };

export const WorktreeStorageReportRequestSchema = z.object({
  type: z.literal("worktree.storage.report.request"),
  requestId: z.string(),
  /** Walk disk sizes and saved thread/run files when true. Defaults to false. */
  measure: z.boolean().optional(),
  /** Idle threshold in days (0..3650). Defaults to 7 on the Host. */
  idleDays: z.number().min(0).max(3650).optional(),
});

export const WorktreeStorageReportResponseSchema = z.object({
  type: z.literal("worktree.storage.report.response"),
  payload: z.object({
    requestId: z.string(),
    report: WorktreeStorageReportSchema.nullable(),
    ...refusal,
  }),
});

export const WorktreeStorageRemoveResultSchema = z.object({
  path: z.string(),
  removed: z.boolean(),
  keptBecause: z.string().nullable(),
  reason: z.string().nullable(),
});
export type WorktreeStorageRemoveResult = z.infer<typeof WorktreeStorageRemoveResultSchema>;

export const WorktreeStorageRemoveRequestSchema = z.object({
  type: z.literal("worktree.storage.remove.request"),
  requestId: z.string(),
  /** Exact worktree paths chosen by the owner. */
  paths: z.array(z.string().min(1)).min(1).max(200),
  /** Idle threshold in days (0..3650). Defaults to 7 on the Host. */
  idleDays: z.number().min(0).max(3650).optional(),
  /** Explicit owner confirmation required for every manual deletion request; false is refused by the Host. */
  acknowledged: z.boolean(),
});

export const WorktreeStorageRemoveResponseSchema = z.object({
  type: z.literal("worktree.storage.remove.response"),
  payload: z.object({
    requestId: z.string(),
    results: z.array(WorktreeStorageRemoveResultSchema),
    ...refusal,
  }),
});
