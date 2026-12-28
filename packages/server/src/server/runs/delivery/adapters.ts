import { createHash, randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, readFile, unlink } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  AgentUpdateStatusSchema,
  SourceUpgradeSchema,
} from "@getpaseo/protocol/installation-upgrades";
import { z } from "zod";

import { writeJsonFileAtomic } from "../../atomic-file.js";
import type { RecoverableMergeGate } from "../../factory/lean/merge-gate.js";
import type { PullRef } from "../../factory/lean/types.js";
import { syncDirectory } from "../record/store.js";
import type {
  DeliveryActionPorts,
  DeliveryInstallStatus,
  DeliveryMergeOutcome,
} from "./actions.js";

/**
 * Real disconnected adapters implementing `DeliveryActionPorts` for Milestone 7 Stages 3 and 4:
 * - `createLeanDeliveryMergeAdapter`: merges PRs strictly through Lean's untouched
 *   `RecoverableMergeGate` (`factory/lean/merge-gate.ts`), pinned to the exact PR number and
 *   40-char head commit. Never bypasses the merge gate.
 * - `createInstallationUpgradeAdapter`: submits tracked `POST /api/installation/source-upgrades`
 *   requests through the scoped Host installation client with atomic `temp + link(2)` local
 *   idempotency fencing so crashes or retries never double-submit an upgrade, and inspects
 *   completion via `GET /api/installation/source-upgrades/:id` + `GET /api/installation/update-status`.
 *   Never calls owner approval routes or approves requests on the owner's behalf.
 *
 * Remains disconnected from `openGraphRuns` and `bootstrap.ts` until earlier stages qualify.
 */

const SHA_40 = /^[0-9a-f]{40}$/u;
const StrictUuidSchema = z.string().uuid();
const HEADER_TOKEN_RE = /^[\x21-\x7e]+$/u;
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

export interface DeliveryPullFacts {
  number: number;
  state: "OPEN" | "MERGED" | "CLOSED";
  headSha: string;
  checks: PullRef["checks"];
  mergeable: boolean | null;
}

export interface LeanDeliveryMergeAdapterOptions {
  /** Resolves the issue number tracked by Lean's merge gate for this PR, or null if unknown. */
  issueForPr(pr: number, signal: AbortSignal): Promise<number | null>;
  /** Reads fresh GitHub pull request facts for this PR number. */
  readPull(pr: number, signal: AbortSignal): Promise<DeliveryPullFacts | null>;
  /** Lean's untouched merge gate (`factory/lean/merge-gate.ts`). Never bypassed. */
  mergeGate: RecoverableMergeGate;
  /** Optional hook recorded only after Lean's merge gate confirms a valid 40-char merge commit. */
  onMerged?(input: {
    pr: number;
    issue: number;
    expectedHead: string;
    mergeCommit: string;
  }): Promise<void>;
}

export interface InstallationCoordinatorClientConfig {
  /** Coordinator origin: `https://` or loopback `http://127.0.0.1` / `http://localhost` / `http://[::1]` only. */
  origin: string;
  /** Scoped Host-agent bearer token. Never written to receipts or error messages. */
  token: string;
  /** Source upgrades require the trusted Host agent credential. */
  kind: "host-agent";
}

export interface InstallationUpgradeAdapterOptions {
  client: InstallationCoordinatorClientConfig;
  /** Durable private directory where per-ticket install submission receipts are fenced. */
  receiptDir: string;
  /** Explicit trusted parent directory beneath which every platform-native ancestor is symlink-checked. */
  trustedRoot: string;
  /** Optional display label sent as `requester` (display only, never authority). */
  requester?: string;
  /** Optional custom reason string for `POST /api/installation/source-upgrades`. */
  reasonFor?: (input: { runId: string; commit: string }) => string;
  /**
   * Optional additional served-interface verifier called after coordinator step and
   * `update-status` commit/coordinator alignment checks pass.
   */
  verifyServedInterface?: (input: {
    commit: string;
    requestId: string;
    signal: AbortSignal;
  }) => Promise<string | null>;
  /** Optional fetch override for deterministic tests; defaults to global `fetch`. */
  fetchImpl?: typeof fetch;
  /** Optional directory fsync override for deterministic tests; defaults to `syncDirectory`. */
  syncDir?: (directory: string) => Promise<void>;
  /** Request timeout in milliseconds (defaults to 60_000). */
  requestTimeoutMs?: number;
  now?: () => string;
  /** Optional test hook invoked after temp receipt sync and before atomic `link(2)`. */
  beforeReceiptLink?: () => Promise<void>;
}

export interface DeliveryActionPortsOptions {
  merge: LeanDeliveryMergeAdapterOptions;
  install: InstallationUpgradeAdapterOptions;
}

function normalizeSha40(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  return SHA_40.test(trimmed) ? trimmed : null;
}

function isUnfinishedPull(pull: DeliveryPullFacts): boolean {
  return pull.checks === "pending" || pull.mergeable === null;
}

async function classifyAfterGateRefusal(
  readPull: LeanDeliveryMergeAdapterOptions["readPull"],
  pr: number,
  expectedHead: string,
  signal: AbortSignal,
  reason: string,
): Promise<DeliveryMergeOutcome> {
  const fresh = await readPull(pr, signal);
  if (!fresh || fresh.number !== pr) return { kind: "refused", reason };
  const freshHead = normalizeSha40(fresh.headSha);
  if (fresh.state === "MERGED") {
    if (freshHead !== expectedHead) {
      return {
        kind: "refused",
        reason: `Pull request #${pr} merged at ${fresh.headSha}, not expected ${expectedHead}.`,
      };
    }
    return { kind: "waiting", reason };
  }
  if (fresh.state !== "OPEN") {
    return { kind: "refused", reason: `Pull request #${pr} is ${fresh.state}.` };
  }
  if (freshHead !== expectedHead) {
    return {
      kind: "out-of-date",
      reason: `Pull request #${pr} moved to ${fresh.headSha} (expected ${expectedHead}).`,
    };
  }
  return isUnfinishedPull(fresh) ? { kind: "waiting", reason } : { kind: "refused", reason };
}

async function recoverAlreadyMerged(
  options: LeanDeliveryMergeAdapterOptions,
  input: { pr: number; issue: number; expectedHead: string; pull: DeliveryPullFacts },
): Promise<DeliveryMergeOutcome> {
  const pullHead = normalizeSha40(input.pull.headSha);
  if (pullHead !== input.expectedHead) {
    return {
      kind: "refused",
      reason: `Pull request #${input.pr} merged at ${input.pull.headSha}, not expected ${input.expectedHead}.`,
    };
  }
  const recovered = await options.mergeGate.recoverMerged(input.issue, {
    number: input.pull.number,
    headSha: pullHead,
    checks: input.pull.checks,
  });
  if ("mergeSha" in recovered) {
    const mergeCommit = normalizeSha40(recovered.mergeSha);
    if (!mergeCommit) {
      return {
        kind: "refused",
        reason: `Merge gate recovery returned invalid merge commit "${recovered.mergeSha}".`,
      };
    }
    await options.onMerged?.({
      pr: input.pr,
      issue: input.issue,
      expectedHead: input.expectedHead,
      mergeCommit,
    });
    return {
      kind: "merged",
      mergeCommit,
      summary: `Confirmed merged pull request #${input.pr} (${input.expectedHead}) as ${mergeCommit}.`,
    };
  }
  return recovered.code
    ? { kind: "refused", reason: recovered.refused }
    : { kind: "waiting", reason: recovered.refused };
}

/**
 * Adapts Lean's untouched `RecoverableMergeGate` to `DeliveryActionPorts["mergeThroughGate"]`.
 * Never merges outside the gate and refuses any PR number or head commit mismatch.
 */
export function createLeanDeliveryMergeAdapter(
  options: LeanDeliveryMergeAdapterOptions,
): DeliveryActionPorts["mergeThroughGate"] {
  return async ({ pr, expectedHead: rawExpectedHead, signal }) => {
    const expectedHead = normalizeSha40(rawExpectedHead);
    if (!Number.isInteger(pr) || pr <= 0 || !expectedHead) {
      return {
        kind: "refused",
        reason: "Delivery merge adapter requires a positive PR number and 40-char head commit.",
      };
    }
    const issue = await options.issueForPr(pr, signal);
    if (issue === null || !Number.isInteger(issue) || issue <= 0) {
      return {
        kind: "refused",
        reason: `No Lean merge-gate issue is linked to pull request #${pr}.`,
      };
    }
    const pull = await options.readPull(pr, signal);
    if (!pull || pull.number !== pr) {
      return { kind: "refused", reason: `Pull request #${pr} was not found.` };
    }
    if (pull.state === "MERGED") {
      return recoverAlreadyMerged(options, { pr, issue, expectedHead, pull });
    }
    if (pull.state !== "OPEN") {
      return { kind: "refused", reason: `Pull request #${pr} is ${pull.state}.` };
    }
    const pullHead = normalizeSha40(pull.headSha);
    if (pullHead !== expectedHead) {
      return {
        kind: "out-of-date",
        reason: `Pull request #${pr} moved to ${pull.headSha} (expected ${expectedHead}).`,
      };
    }
    if (isUnfinishedPull(pull)) {
      return {
        kind: "waiting",
        reason: `Pull request #${pr} is still waiting on GitHub checks or mergeability.`,
      };
    }

    const decision = await options.mergeGate.evaluate(issue);
    if (!decision.ready) {
      return classifyAfterGateRefusal(
        options.readPull,
        pr,
        expectedHead,
        signal,
        decision.waitingOn,
      );
    }
    const decisionHead = normalizeSha40(decision.pr.headSha);
    if (decision.pr.number !== pr || decisionHead !== expectedHead) {
      return classifyAfterGateRefusal(
        options.readPull,
        pr,
        expectedHead,
        signal,
        `Merge gate approved PR #${decision.pr.number} at ${decision.pr.headSha}, not PR #${pr} at ${expectedHead}.`,
      );
    }

    const result = await options.mergeGate.merge(
      issue,
      decision.pr,
      decision.verdict,
      decision.acceptance,
    );
    if ("mergeSha" in result) {
      const mergeCommit = normalizeSha40(result.mergeSha);
      if (!mergeCommit) {
        return {
          kind: "refused",
          reason: `Merge gate returned invalid merge commit "${result.mergeSha}".`,
        };
      }
      await options.onMerged?.({ pr, issue, expectedHead, mergeCommit });
      return {
        kind: "merged",
        mergeCommit,
        summary: `Merged pull request #${pr} (${expectedHead}) through Lean merge gate as ${mergeCommit}.`,
      };
    }
    if (result.code === "merge-inconsistent") {
      return { kind: "refused", reason: result.refused };
    }
    return classifyAfterGateRefusal(options.readPull, pr, expectedHead, signal, result.refused);
  };
}

const SubmittingInstallReceiptSchema = z.strictObject({
  status: z.literal("submitting"),
  idempotencyKey: z.string().min(1),
  runId: z.string().min(1),
  commit: z.string().regex(SHA_40),
  startedAt: z.string().min(1),
});

const SubmittedInstallReceiptSchema = z.strictObject({
  status: z.literal("submitted"),
  idempotencyKey: z.string().min(1),
  runId: z.string().min(1),
  commit: z.string().regex(SHA_40),
  requestId: StrictUuidSchema,
  startedAt: z.string().min(1),
  submittedAt: z.string().min(1),
});

const InstallReceiptSchema = z.discriminatedUnion("status", [
  SubmittingInstallReceiptSchema,
  SubmittedInstallReceiptSchema,
]);
type InstallReceipt = z.infer<typeof InstallReceiptSchema>;

function isAllowedCoordinatorOrigin(base: URL): boolean {
  if (base.username || base.password) return false;
  if (base.protocol === "https:") return true;
  if (base.protocol !== "http:") return false;
  return (
    base.hostname === "127.0.0.1" || base.hostname === "localhost" || base.hostname === "[::1]"
  );
}

function validateCoordinatorClient(client: InstallationCoordinatorClientConfig): {
  base: URL;
  token: string;
} {
  if (client.kind !== "host-agent") {
    throw new Error(
      "Source upgrades require the trusted Host agent credential (kind: host-agent).",
    );
  }
  const token = client.token;
  if (!token || !HEADER_TOKEN_RE.test(token)) {
    throw new Error(
      "Installation coordinator bearer token must contain only printable non-whitespace ASCII characters.",
    );
  }
  const base = new URL(client.origin);
  if (!isAllowedCoordinatorOrigin(base)) {
    throw new Error(
      "Installation coordinator origin must use https:// (or loopback http://) without URL credentials.",
    );
  }
  return { base, token };
}

function sanitizeCredentialText(text: string, token: string): string {
  let cleaned = text.replace(/\bBearer\s+\S+/giu, "Bearer [redacted]");
  if (token) {
    cleaned = cleaned.split(token).join("[redacted]");
    const encoded = encodeURIComponent(token);
    if (encoded && encoded !== token) {
      cleaned = cleaned.split(encoded).join("[redacted]");
    }
  }
  return cleaned;
}

async function readJsonBody(
  response: Response,
  token: string,
  label: string,
): Promise<{ ok: true; value: unknown } | { ok: false; reason: string }> {
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      reason: `${label}: ${sanitizeCredentialText(raw, token)}`,
    };
  }
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return {
      ok: false,
      reason: `${label}: coordinator returned invalid JSON.`,
    };
  }
}

function splitNativeRelativePath(rel: string): string[] {
  return rel ? rel.split(sep).filter((segment) => segment.length > 0) : [];
}

function validateReceiptRoot(
  receiptDir: string,
  trustedRoot: string,
): { root: string; dir: string; parts: string[] } {
  if (!trustedRoot.trim()) {
    throw new Error("Installation upgrade adapter requires an explicit trustedRoot directory.");
  }
  const root = resolve(trustedRoot);
  const dir = resolve(receiptDir);
  const rel = relative(root, dir);
  const parts = splitNativeRelativePath(rel);
  if (rel.startsWith("..") || isAbsolute(rel) || parts.includes("..")) {
    throw new Error(`Delivery install receipt directory ${dir} escapes trusted root ${root}.`);
  }
  return { root, dir, parts };
}

async function assertNoSymlink(targetPath: string): Promise<void> {
  try {
    const info = await lstat(targetPath);
    if (info.isSymbolicLink()) {
      throw new Error(`Refusing symlinked delivery install receipt path: ${targetPath}`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return;
    throw error;
  }
}

function installReceiptPath(receiptDir: string, idempotencyKey: string): string {
  const digest = createHash("sha256").update(idempotencyKey).digest("hex");
  return join(resolve(receiptDir), `${digest}.json`);
}

async function assertSafeReceiptHierarchy(
  receiptDir: string,
  filePath: string,
  trustedRoot: string,
): Promise<void> {
  const { root, parts } = validateReceiptRoot(receiptDir, trustedRoot);
  await assertNoSymlink(root);
  let cursor = root;
  for (const segment of parts) {
    cursor = join(cursor, segment);
    await assertNoSymlink(cursor);
  }
  await assertNoSymlink(filePath);
}

async function ensureSafeReceiptDirectory(
  receiptDir: string,
  trustedRoot: string,
  syncDir: (directory: string) => Promise<void>,
): Promise<void> {
  const { root, parts } = validateReceiptRoot(receiptDir, trustedRoot);
  await assertNoSymlink(root);
  let cursor = root;
  for (const segment of parts) {
    const parent = cursor;
    cursor = join(cursor, segment);
    await assertNoSymlink(cursor);
    let existed = true;
    try {
      const info = await lstat(cursor);
      if (!info.isDirectory()) {
        throw new Error(`Delivery install receipt ancestor is not a directory: ${cursor}`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
      existed = false;
    }
    if (!existed) {
      try {
        await mkdir(cursor, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error;
      }
      await assertNoSymlink(cursor);
      const info = await lstat(cursor);
      if (!info.isDirectory()) {
        throw new Error(`Delivery install receipt ancestor is not a directory: ${cursor}`);
      }
    }
    // Always sync every ancestor directory entry on every claim (including existing and EEXIST
    // paths) so a concurrent creator or failed prior sync cannot leave an ancestor unsynced before POST.
    await syncDir(parent);
  }
}

async function readInstallReceipt(
  receiptDir: string,
  expected: { idempotencyKey: string; commit: string },
  trustedRoot: string,
): Promise<InstallReceipt | null> {
  const dir = resolve(receiptDir);
  const filePath = installReceiptPath(dir, expected.idempotencyKey);
  await assertSafeReceiptHierarchy(dir, filePath, trustedRoot);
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
  } catch (error) {
    throw new Error(`Damaged delivery install receipt JSON at ${filePath}`, { cause: error });
  }
  const validated = InstallReceiptSchema.safeParse(parsed);
  if (!validated.success) {
    throw new Error(`Invalid delivery install receipt structure at ${filePath}`);
  }
  if (
    validated.data.idempotencyKey !== expected.idempotencyKey ||
    validated.data.commit !== expected.commit
  ) {
    throw new Error(
      `Delivery install receipt identity mismatch at ${filePath}: expected ${expected.idempotencyKey}/${expected.commit}.`,
    );
  }
  return validated.data;
}

async function claimSubmittingReceipt(
  receiptDir: string,
  receipt: Extract<InstallReceipt, { status: "submitting" }>,
  trustedRoot: string,
  syncDir: (directory: string) => Promise<void>,
  beforeReceiptLink?: () => Promise<void>,
): Promise<{ kind: "claimed" } | { kind: "existing"; receipt: InstallReceipt }> {
  const validated = SubmittingInstallReceiptSchema.parse(receipt);
  const dir = resolve(receiptDir);
  const filePath = installReceiptPath(dir, validated.idempotencyKey);
  await ensureSafeReceiptDirectory(dir, trustedRoot, syncDir);
  await assertSafeReceiptHierarchy(dir, filePath, trustedRoot);

  const tempPath = join(dir, `.install-receipt.${randomUUID()}.tmp`);
  const payload = `${JSON.stringify(validated, null, 2)}\n`;
  try {
    const handle = await open(tempPath, "wx", 0o600);
    try {
      await handle.writeFile(payload, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (beforeReceiptLink) {
      await beforeReceiptLink();
      await assertSafeReceiptHierarchy(dir, filePath, trustedRoot);
    }
    try {
      await link(tempPath, filePath);
      await syncDir(dir);
      return { kind: "claimed" };
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error;
      const existing = await readInstallReceipt(
        dir,
        {
          idempotencyKey: validated.idempotencyKey,
          commit: validated.commit,
        },
        trustedRoot,
      );
      if (!existing) {
        throw new Error(`Delivery install receipt disappeared after EEXIST at ${filePath}`, {
          cause: error,
        });
      }
      return { kind: "existing", receipt: existing };
    }
  } finally {
    await unlink(tempPath).catch(() => {});
  }
}

async function writeSubmittedReceipt(
  receiptDir: string,
  receipt: Extract<InstallReceipt, { status: "submitted" }>,
  trustedRoot: string,
  syncDir: (directory: string) => Promise<void>,
): Promise<void> {
  const validated = SubmittedInstallReceiptSchema.parse(receipt);
  const dir = resolve(receiptDir);
  const filePath = installReceiptPath(dir, validated.idempotencyKey);
  await assertSafeReceiptHierarchy(dir, filePath, trustedRoot);
  await writeJsonFileAtomic(filePath, validated);
  await syncDir(dir);
}

async function extractCoordinatorError(response: Response, token: string): Promise<string> {
  const body = await readJsonBody(response, token, "Coordinator error response");
  const payload =
    body.ok && body.value && typeof body.value === "object"
      ? (body.value as { error?: unknown })
      : null;
  const rawDetail = typeof payload?.error === "string" ? payload.error.trim() : "";
  const safeDetail = rawDetail ? `: ${sanitizeCredentialText(rawDetail, token)}` : "";
  return `Installation coordinator rejected request (${response.status})${safeDetail}`;
}

function verifySucceededSteps(
  steps: readonly { name: string; status: string; detail: string }[],
): string | null {
  const hostSteps = steps.filter((step) => step.name === "host");
  if (hostSteps.length !== 1 || hostSteps[0]!.status !== "succeeded") {
    return `Source upgrade requires exactly one succeeded Host step (count=${hostSteps.length}, status=${hostSteps[0]?.status ?? "missing"}).`;
  }
  const coordinatorSteps = steps.filter((step) => step.name === "coordinator");
  if (coordinatorSteps.length !== 1 || coordinatorSteps[0]!.status !== "succeeded") {
    return `Source upgrade requires exactly one succeeded coordinator step (count=${coordinatorSteps.length}, status=${coordinatorSteps[0]?.status ?? "missing"}).`;
  }
  return null;
}

function verifyCoordinatorAlignment(
  follow: z.infer<typeof AgentUpdateStatusSchema>["coordinatorFollow"],
): string | null {
  if (!follow || follow.available !== false) {
    return "Coordinator follow status is missing or indicates coordinator has not followed Host.";
  }
  const releases = follow.current;
  if (
    !releases ||
    !releases.coordinatorRelease.trim() ||
    !releases.runningRelease.trim() ||
    !releases.hostRelease.trim()
  ) {
    return "Coordinator update-status is missing positive release alignment evidence.";
  }
  if (
    releases.coordinatorRelease !== releases.hostRelease ||
    releases.runningRelease !== releases.hostRelease
  ) {
    return `Coordinator releases do not match Host release (${releases.coordinatorRelease} / ${releases.runningRelease} vs ${releases.hostRelease}).`;
  }
  return null;
}

async function resolveServedInterfaceFromUpdateStatus(input: {
  base: URL;
  token: string;
  fetchImpl: typeof fetch;
  installedCommit: string;
  signal: AbortSignal;
}): Promise<{ ok: true; servedInterface: string } | { ok: false; reason: string }> {
  let response: Response;
  try {
    response = await input.fetchImpl(new URL("/api/installation/update-status", input.base), {
      method: "GET",
      headers: { Authorization: `Bearer ${input.token}` },
      redirect: "error",
      signal: input.signal,
    });
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: sanitizeCredentialText(raw, input.token) };
  }
  if (!response.ok) {
    return { ok: false, reason: await extractCoordinatorError(response, input.token) };
  }
  const body = await readJsonBody(response, input.token, "Coordinator update-status");
  if (!body.ok) return body;
  const parsed = AgentUpdateStatusSchema.safeParse(body.value);
  if (!parsed.success) {
    return { ok: false, reason: "Coordinator update-status returned an invalid payload." };
  }
  const current = parsed.data.current;
  if (!current || current.sourceCommit.toLowerCase() !== input.installedCommit) {
    return {
      ok: false,
      reason: sanitizeCredentialText(
        `Coordinator update-status reports installed commit ${current?.sourceCommit ?? "none"}, expected ${input.installedCommit}.`,
        input.token,
      ),
    };
  }
  const alignmentError = verifyCoordinatorAlignment(parsed.data.coordinatorFollow);
  if (alignmentError) {
    return { ok: false, reason: sanitizeCredentialText(alignmentError, input.token) };
  }
  const served = sanitizeCredentialText(
    current.version?.trim() || current.release?.trim() || "",
    input.token,
  );
  if (!served) {
    return {
      ok: false,
      reason: "Coordinator update-status did not report an installed version or release label.",
    };
  }
  return { ok: true, servedInterface: served };
}

/**
 * Adapts the scoped Host installation coordinator client (`request-source-upgrade` /
 * `source-upgrade-status` / `update-status`) to `DeliveryActionPorts`.
 * Uses atomic local receipt fencing so retries or restarts never double-submit an upgrade,
 * and never calls owner approval routes.
 */
export function createInstallationUpgradeAdapter(
  options: InstallationUpgradeAdapterOptions,
): Pick<DeliveryActionPorts, "submitInstallRequest" | "inspectInstallRequest"> {
  const { base, token } = validateCoordinatorClient(options.client);
  validateReceiptRoot(options.receiptDir, options.trustedRoot);
  const fetchImpl = options.fetchImpl ?? fetch;
  const syncDir = options.syncDir ?? syncDirectory;
  const timeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const now = options.now ?? (() => new Date().toISOString());

  async function submitInstallRequest(input: {
    idempotencyKey: string;
    runId: string;
    commit: string;
    signal: AbortSignal;
  }): Promise<{ requestId: string }> {
    const commit = normalizeSha40(input.commit);
    if (!commit) {
      throw new Error(`Invalid 40-char commit for source upgrade: "${input.commit}"`);
    }
    if (!input.idempotencyKey.trim()) {
      throw new Error("Source upgrade submission requires a non-empty idempotencyKey.");
    }
    if (input.signal.aborted) {
      throw new Error("Source upgrade submission cancelled before receipt claim.");
    }
    const startedAt = now();
    const claim = await claimSubmittingReceipt(
      options.receiptDir,
      {
        status: "submitting",
        idempotencyKey: input.idempotencyKey,
        runId: input.runId,
        commit,
        startedAt,
      },
      options.trustedRoot,
      syncDir,
      options.beforeReceiptLink,
    );
    if (claim.kind === "existing") {
      if (claim.receipt.status === "submitted") {
        return { requestId: claim.receipt.requestId };
      }
      throw new Error(
        `Source upgrade submission for ${commit} (${input.idempotencyKey}) is already in flight or interrupted; inspect Installation controls before retrying.`,
      );
    }

    const reason =
      options.reasonFor?.({ runId: input.runId, commit }) ??
      `Install reviewed main commit ${commit.slice(0, 12)} via delivery graph run ${input.runId}`;
    const requestBody: Record<string, string> = {
      commit,
      reason: reason.trim().slice(0, 500),
      ...(options.requester?.trim() ? { requester: options.requester.trim() } : {}),
    };

    // Never abort an in-flight POST on caller stop(); only bound with the coordinator timeout.
    // Capture only the sanitized message so credential-bearing transport errors cannot leak via cause.
    let response: Response | null = null;
    let transportFailure: string | null = null;
    try {
      response = await fetchImpl(new URL("/api/installation/source-upgrades", base), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(requestBody),
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error);
      transportFailure = sanitizeCredentialText(raw, token);
    }
    if (transportFailure !== null || !response) {
      throw new Error(transportFailure ?? "Source upgrade request failed.");
    }
    if (!response.ok) {
      throw new Error(await extractCoordinatorError(response, token));
    }
    const body = await readJsonBody(response, token, "Source upgrade submission");
    if (!body.ok) {
      throw new Error(body.reason);
    }
    const parsed = SourceUpgradeSchema.safeParse(body.value);
    if (!parsed.success) {
      throw new Error("Installation coordinator returned an invalid source-upgrade record.");
    }
    if (parsed.data.sourceCommit.toLowerCase() !== commit) {
      throw new Error(
        sanitizeCredentialText(
          `Installation coordinator created upgrade ${parsed.data.id} for ${parsed.data.sourceCommit}, expected ${commit}.`,
          token,
        ),
      );
    }
    await writeSubmittedReceipt(
      options.receiptDir,
      {
        status: "submitted",
        idempotencyKey: input.idempotencyKey,
        runId: input.runId,
        commit,
        requestId: parsed.data.id,
        startedAt,
        submittedAt: now(),
      },
      options.trustedRoot,
      syncDir,
    );
    return { requestId: parsed.data.id };
  }

  async function resolveSucceededUpgrade(
    record: z.infer<typeof SourceUpgradeSchema>,
    requestId: string,
    inspectSignal: AbortSignal,
  ): Promise<DeliveryInstallStatus> {
    const stepProblem = verifySucceededSteps(record.steps);
    if (stepProblem) return { kind: "failed", reason: stepProblem };
    const sourceCommit = record.sourceCommit.toLowerCase();
    const effectiveCommit = (record.effectiveCommit ?? record.sourceCommit).toLowerCase();
    if (effectiveCommit !== sourceCommit) {
      return {
        kind: "failed",
        reason: `Source upgrade effectiveCommit ${effectiveCommit} differs from sourceCommit ${sourceCommit}.`,
      };
    }
    // Always verify live commit and Host/coordinator alignment via update-status.
    const aligned = await resolveServedInterfaceFromUpdateStatus({
      base,
      token,
      fetchImpl,
      installedCommit: effectiveCommit,
      signal: inspectSignal,
    });
    if (!aligned.ok) return { kind: "failed", reason: aligned.reason };
    let servedInterface = aligned.servedInterface;
    if (options.verifyServedInterface) {
      let verified: string | null = null;
      let verifyFailure: string | null = null;
      try {
        verified = await options.verifyServedInterface({
          commit: effectiveCommit,
          requestId,
          signal: inspectSignal,
        });
      } catch (error) {
        const raw = error instanceof Error ? error.message : String(error);
        verifyFailure = sanitizeCredentialText(raw, token);
      }
      if (verifyFailure !== null) {
        return { kind: "failed", reason: verifyFailure };
      }
      if (!verified || !verified.trim()) {
        return {
          kind: "failed",
          reason: "Served interface verification did not confirm the installed commit.",
        };
      }
      servedInterface = verified.trim();
    }
    return {
      kind: "installed",
      installedCommit: effectiveCommit,
      servedInterface: sanitizeCredentialText(servedInterface, token),
      summary: sanitizeCredentialText(
        record.detail || `Installed commit ${effectiveCommit}.`,
        token,
      ),
    };
  }

  async function inspectInstallRequest(input: {
    requestId: string;
    signal: AbortSignal;
  }): Promise<DeliveryInstallStatus> {
    const requestId = input.requestId.trim();
    if (!StrictUuidSchema.safeParse(requestId).success) {
      return { kind: "failed", reason: `Invalid source upgrade requestId "${input.requestId}".` };
    }
    const inspectSignal = AbortSignal.any([input.signal, AbortSignal.timeout(timeoutMs)]);
    let response: Response;
    try {
      response = await fetchImpl(new URL(`/api/installation/source-upgrades/${requestId}`, base), {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
        redirect: "error",
        signal: inspectSignal,
      });
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error);
      return { kind: "failed", reason: sanitizeCredentialText(raw, token) };
    }
    if (!response.ok) {
      return { kind: "failed", reason: await extractCoordinatorError(response, token) };
    }
    const body = await readJsonBody(response, token, "Source upgrade status");
    if (!body.ok) {
      return { kind: "failed", reason: body.reason };
    }
    const parsed = SourceUpgradeSchema.safeParse(body.value);
    if (!parsed.success) {
      return {
        kind: "failed",
        reason: "Installation coordinator returned an invalid status payload.",
      };
    }
    const record = parsed.data;
    if (record.id !== requestId) {
      return {
        kind: "failed",
        reason: sanitizeCredentialText(
          `Coordinator returned upgrade ${record.id} when inspecting ${requestId}.`,
          token,
        ),
      };
    }

    const safeDetail = record.detail ? sanitizeCredentialText(record.detail, token) : "";
    switch (record.status) {
      case "pending":
      case "approved":
      case "running":
        return {
          kind: "pending",
          reason: safeDetail || `Source upgrade ${requestId} is ${record.status}.`,
        };
      case "rejected":
        return {
          kind: "rejected",
          reason: safeDetail || `Source upgrade ${requestId} was rejected.`,
        };
      case "cancelled":
        return {
          kind: "superseded",
          reason: safeDetail || `Source upgrade ${requestId} was cancelled.`,
        };
      case "failed":
        return {
          kind: "failed",
          reason: safeDetail || `Source upgrade ${requestId} failed.`,
        };
      case "succeeded":
        return resolveSucceededUpgrade(record, requestId, inspectSignal);
    }
  }

  return { submitInstallRequest, inspectInstallRequest };
}

/** Composes Lean's merge-gate adapter and the installation coordinator upgrade adapter. */
export function createDeliveryActionPorts(
  options: DeliveryActionPortsOptions,
): DeliveryActionPorts {
  const mergeThroughGate = createLeanDeliveryMergeAdapter(options.merge);
  const install = createInstallationUpgradeAdapter(options.install);
  return {
    mergeThroughGate,
    ...install,
  };
}
