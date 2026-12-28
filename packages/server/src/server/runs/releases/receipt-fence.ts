import { lstat, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";

import { writeJsonFileAtomic } from "../../atomic-file.js";
import { RELEASE_ACTIONS, type ReleaseAction } from "./graphs.js";

/**
 * Durable per-ticket receipt fence for release side effects.
 *
 * Mirrors the release executor's core safety rule (`factory/lean/delivery/executor.ts`):
 * - Write a `started` receipt atomically BEFORE launching any side-effect operation.
 * - If recovery or a repeated start sees a `started` receipt without a terminal outcome, NEVER
 *   re-run the side effect; report `unknown` so the owner resolves it explicitly.
 * - If a terminal `completed` or `failed` receipt already exists, replay it idempotently.
 * - Refuse symlinks or damaged receipt JSON fail-closed.
 */

export const RECEIPT_FILE_NAME = "release-receipt.json";

const actionSchema = z.enum(RELEASE_ACTIONS);

const StartedReceiptSchema = z.strictObject({
  status: z.literal("started"),
  action: actionSchema,
  idempotencyKey: z.string().min(1),
  startedAt: z.string().min(1),
});

const CompletedReceiptSchema = z.strictObject({
  status: z.literal("completed"),
  action: actionSchema,
  idempotencyKey: z.string().min(1),
  startedAt: z.string().min(1),
  finishedAt: z.string().min(1),
  outcome: z.string().min(1),
  values: z.record(z.string(), z.string()),
  summary: z.string(),
});

const UnknownReceiptSchema = z.strictObject({
  status: z.literal("unknown"),
  action: actionSchema,
  idempotencyKey: z.string().min(1),
  startedAt: z.string().min(1),
  finishedAt: z.string().min(1),
  reason: z.string().min(1),
});

const FailedReceiptSchema = z.strictObject({
  status: z.literal("failed"),
  action: actionSchema,
  idempotencyKey: z.string().min(1),
  startedAt: z.string().min(1),
  finishedAt: z.string().min(1),
  reason: z.string().min(1),
});

export const ReleaseStepReceiptSchema = z.discriminatedUnion("status", [
  StartedReceiptSchema,
  CompletedReceiptSchema,
  UnknownReceiptSchema,
  FailedReceiptSchema,
]);
export type ReleaseStepReceipt = z.infer<typeof ReleaseStepReceiptSchema>;

async function assertNoSymlink(targetPath: string): Promise<void> {
  try {
    const info = await lstat(targetPath);
    if (info.isSymbolicLink()) {
      throw new Error(`Refusing symlinked release receipt path: ${targetPath}`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return;
    throw error;
  }
}

export function releaseReceiptPath(stepDir: string): string {
  return join(stepDir, RECEIPT_FILE_NAME);
}

/** Reads an existing receipt for this ticket, failing closed on symlinks, corruption, or mismatch. */
export async function readReleaseReceipt(
  stepDir: string,
  expected: { action: ReleaseAction; idempotencyKey: string },
): Promise<ReleaseStepReceipt | null> {
  await assertNoSymlink(stepDir);
  const filePath = releaseReceiptPath(stepDir);
  await assertNoSymlink(filePath);
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Damaged release receipt JSON at ${filePath}`);
  }
  const validated = ReleaseStepReceiptSchema.safeParse(parsed);
  if (!validated.success) {
    throw new Error(`Invalid release receipt structure at ${filePath}`);
  }
  if (
    validated.data.action !== expected.action ||
    validated.data.idempotencyKey !== expected.idempotencyKey
  ) {
    throw new Error(
      `Release receipt identity mismatch at ${filePath}: expected ${expected.action}/${expected.idempotencyKey}.`,
    );
  }
  return validated.data;
}

/** Atomically writes a validated release step receipt, refusing symlinked directories or files. */
export async function writeReleaseReceipt(
  stepDir: string,
  receipt: ReleaseStepReceipt,
): Promise<void> {
  const validated = ReleaseStepReceiptSchema.parse(receipt);
  const filePath = releaseReceiptPath(stepDir);
  await mkdir(dirname(filePath), { recursive: true });
  await assertNoSymlink(stepDir);
  await assertNoSymlink(filePath);
  await writeJsonFileAtomic(filePath, validated);
}
