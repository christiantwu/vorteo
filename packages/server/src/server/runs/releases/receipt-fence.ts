import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, readFile, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { z } from "zod";

import { writeJsonFileAtomic } from "../../atomic-file.js";
import { RELEASE_ACTIONS, type ReleaseAction } from "./graphs.js";

/**
 * Durable per-ticket receipt fence for release side effects.
 *
 * Mirrors the release executor's core safety rule (`factory/lean/delivery/executor.ts`):
 * - Claim an exclusive `started` receipt (`O_CREAT | O_EXCL`) BEFORE launching any side effect so
 *   concurrent doers can never launch the same side effect twice.
 * - If recovery or a concurrent doer sees an existing `started` receipt without a terminal
 *   outcome, NEVER re-run the side effect; report `unknown` so the owner resolves it explicitly.
 * - If a terminal `completed` or `failed` receipt already exists, replay it idempotently.
 * - Validate every ancestor directory beneath the trusted run root against symlinks and fail
 *   closed on damaged JSON or mismatched identities.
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

export type ReceiptClaimResult =
  | { kind: "claimed" }
  | { kind: "existing"; receipt: ReleaseStepReceipt };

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

/**
 * Infers the trusted run directory (`<runs>/<runId>`) for a `record/store.ts` step directory
 * (`<runs>/<runId>/steps/<place>/<attempt>`) when no explicit trusted root is provided.
 */
function resolveTrustedRoot(stepDir: string, trustedRoot?: string): string {
  if (trustedRoot) return resolve(trustedRoot);
  const resolved = resolve(stepDir);
  const placeDir = dirname(resolved);
  const stepsDir = dirname(placeDir);
  if (stepsDir !== placeDir && dirname(stepsDir) !== stepsDir && basename(stepsDir) === "steps") {
    return dirname(stepsDir);
  }
  return dirname(resolved);
}

/** Validates every directory component from `trustedRoot` down to `stepDir` and the receipt file. */
async function assertSafeReceiptHierarchy(stepDir: string, trustedRoot?: string): Promise<void> {
  const root = resolveTrustedRoot(stepDir, trustedRoot);
  const targetDir = resolve(stepDir);
  const rel = relative(root, targetDir);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`Release receipt directory ${targetDir} escapes trusted root ${root}.`);
  }
  await assertNoSymlink(root);
  let cursor = root;
  const parts = rel ? rel.split(/[\\/]+/).filter(Boolean) : [];
  for (const segment of parts) {
    cursor = join(cursor, segment);
    await assertNoSymlink(cursor);
  }
  await assertNoSymlink(releaseReceiptPath(targetDir));
}

export function releaseReceiptPath(stepDir: string): string {
  return join(stepDir, RECEIPT_FILE_NAME);
}

/** Reads an existing receipt for this ticket, failing closed on symlinks, corruption, or mismatch. */
export async function readReleaseReceipt(
  stepDir: string,
  expected: { action: ReleaseAction; idempotencyKey: string },
  trustedRoot?: string,
): Promise<ReleaseStepReceipt | null> {
  await assertSafeReceiptHierarchy(stepDir, trustedRoot);
  const filePath = releaseReceiptPath(stepDir);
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

export interface ClaimReceiptOptions {
  /** Optional hook invoked after the temp receipt is flushed and closed, immediately before atomic `link()`. */
  beforeLink?: () => Promise<void>;
}

/**
 * Atomically publishes a complete `started` receipt with exclusive first-writer ownership.
 * Writes and syncs the full JSON payload to a private temporary file in the same directory, then
 * publishes it with `link(2)` so concurrent readers never observe an empty or partial receipt and
 * competing claimants receive `EEXIST` and read the already-complete receipt.
 */
export async function claimStartedReleaseReceipt(
  stepDir: string,
  started: Extract<ReleaseStepReceipt, { status: "started" }>,
  trustedRoot?: string,
  options?: ClaimReceiptOptions,
): Promise<ReceiptClaimResult> {
  const validated = StartedReceiptSchema.parse(started);
  await assertSafeReceiptHierarchy(stepDir, trustedRoot);
  await mkdir(stepDir, { recursive: true, mode: 0o700 });
  await assertSafeReceiptHierarchy(stepDir, trustedRoot);
  const filePath = releaseReceiptPath(stepDir);
  const tempPath = join(stepDir, `.release-receipt.${randomUUID()}.tmp`);
  const payload = `${JSON.stringify(validated, null, 2)}\n`;
  try {
    const handle = await open(tempPath, "wx", 0o600);
    try {
      await handle.writeFile(payload, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (options?.beforeLink) {
      await options.beforeLink();
      await assertSafeReceiptHierarchy(stepDir, trustedRoot);
    }
    try {
      await link(tempPath, filePath);
      return { kind: "claimed" };
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error;
      const existing = await readReleaseReceipt(
        stepDir,
        { action: validated.action, idempotencyKey: validated.idempotencyKey },
        trustedRoot,
      );
      if (!existing) {
        throw new Error(`Release receipt disappeared after EEXIST at ${filePath}`, {
          cause: error,
        });
      }
      return { kind: "existing", receipt: existing };
    }
  } finally {
    await unlink(tempPath).catch(() => {});
  }
}

/** Atomically writes a validated release step receipt, refusing symlinked directories or files. */
export async function writeReleaseReceipt(
  stepDir: string,
  receipt: ReleaseStepReceipt,
  trustedRoot?: string,
): Promise<void> {
  const validated = ReleaseStepReceiptSchema.parse(receipt);
  await assertSafeReceiptHierarchy(stepDir, trustedRoot);
  await mkdir(stepDir, { recursive: true, mode: 0o700 });
  await assertSafeReceiptHierarchy(stepDir, trustedRoot);
  const filePath = releaseReceiptPath(stepDir);
  await writeJsonFileAtomic(filePath, validated);
}
