import { createHash, randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, readFile, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import {
  AgentUpdateStatusSchema,
  SourceUpgradeSchema,
} from "@getpaseo/protocol/installation-upgrades";
import { z } from "zod";

import { writeJsonFileAtomic } from "../../atomic-file.js";
import type { RecoverableMergeGate } from "../../factory/lean/merge-gate.js";
import type { PullRef } from "../../factory/lean/types.js";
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
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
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
  /** Optional trusted parent directory beneath which every ancestor component is symlink-checked. */
  trustedRoot?: string;
  /** Optional display label sent as `requester` (display only, never authority). */
  requester?: string;
  /** Optional custom reason string for `POST /api/installation/source-upgrades`. */
  reasonFor?: (input: { runId: string; commit: string }) => string;
  /**
   * Optional served-interface verifier called after the coordinator reports `succeeded`.
   * When omitted, the adapter reads `GET /api/installation/update-status` to verify the installed
   * commit, coordinator alignment, and served version/release.
   */
  verifyServedInterface?: (input: {
    commit: string;
    requestId: string;
    signal: AbortSignal;
  }) => Promise<string | null>;
  /** Optional fetch override for deterministic tests; defaults to global `fetch`. */
  fetchImpl?: typeof fetch;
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
  requestId: z.string().regex(UUID_RE),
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
  const token = client.token.trim();
  if (!token) {
    throw new Error("Installation coordinator bearer token must be non-empty.");
  }
  const base = new URL(client.origin);
  if (!isAllowedCoordinatorOrigin(base)) {
    throw new Error(
      "Installation coordinator origin must use https:// (or loopback http://) without URL credentials.",
    );
  }
  return { base, token };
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
  trustedRoot?: string,
): Promise<void> {
  const dir = resolve(receiptDir);
  const root = trustedRoot ? resolve(trustedRoot) : dirname(dir);
  const rel = relative(root, dir);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`Delivery install receipt directory ${dir} escapes trusted root ${root}.`);
  }
  await assertNoSymlink(root);
  let cursor = root;
  const parts = rel ? rel.split(/[\\/]+/).filter(Boolean) : [];
  for (const segment of parts) {
    cursor = join(cursor, segment);
    await assertNoSymlink(cursor);
  }
  await assertNoSymlink(filePath);
}

async function readInstallReceipt(
  receiptDir: string,
  expected: { idempotencyKey: string; commit: string },
  trustedRoot?: string,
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
  trustedRoot?: string,
  beforeReceiptLink?: () => Promise<void>,
): Promise<{ kind: "claimed" } | { kind: "existing"; receipt: InstallReceipt }> {
  const validated = SubmittingInstallReceiptSchema.parse(receipt);
  const dir = resolve(receiptDir);
  const filePath = installReceiptPath(dir, validated.idempotencyKey);
  await assertSafeReceiptHierarchy(dir, filePath, trustedRoot);
  await mkdir(dir, { recursive: true, mode: 0o700 });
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
  trustedRoot?: string,
): Promise<void> {
  const validated = SubmittedInstallReceiptSchema.parse(receipt);
  const dir = resolve(receiptDir);
  const filePath = installReceiptPath(dir, validated.idempotencyKey);
  await assertSafeReceiptHierarchy(dir, filePath, trustedRoot);
  await writeJsonFileAtomic(filePath, validated);
}

async function extractCoordinatorError(response: Response): Promise<string> {
  const payload = (await response.json().catch(() => null)) as { error?: unknown } | null;
  const detail =
    typeof payload?.error === "string" && payload.error.trim() ? `: ${payload.error.trim()}` : "";
  return `Installation coordinator rejected request (${response.status})${detail}`;
}

function verifySucceededSteps(
  steps: readonly { name: string; status: string; detail: string }[],
): string | null {
  const hostStep = steps.find((step) => step.name === "host");
  if (!hostStep || hostStep.status !== "succeeded") {
    return `Source upgrade reported succeeded without a succeeded Host step (host=${hostStep?.status ?? "missing"}).`;
  }
  const coordinatorStep = steps.find((step) => step.name === "coordinator");
  if (coordinatorStep && coordinatorStep.status !== "succeeded") {
    return `Source upgrade coordinator step did not succeed (coordinator=${coordinatorStep.status}).`;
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
  const response = await input.fetchImpl(new URL("/api/installation/update-status", input.base), {
    method: "GET",
    headers: { Authorization: `Bearer ${input.token}` },
    redirect: "error",
    signal: input.signal,
  });
  if (!response.ok) {
    return { ok: false, reason: await extractCoordinatorError(response) };
  }
  const parsed = AgentUpdateStatusSchema.safeParse(await response.json());
  if (!parsed.success) {
    return { ok: false, reason: "Coordinator update-status returned an invalid payload." };
  }
  const current = parsed.data.current;
  if (!current || current.sourceCommit.toLowerCase() !== input.installedCommit) {
    return {
      ok: false,
      reason: `Coordinator update-status reports installed commit ${current?.sourceCommit ?? "none"}, expected ${input.installedCommit}.`,
    };
  }
  if (parsed.data.coordinatorFollow?.available === true) {
    return {
      ok: false,
      reason: "Coordinator has not yet followed the installed Host release.",
    };
  }
  const served = current.version?.trim() || current.release?.trim() || "";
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
  const fetchImpl = options.fetchImpl ?? fetch;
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
    const response = await fetchImpl(new URL("/api/installation/source-upgrades", base), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(requestBody),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      throw new Error(await extractCoordinatorError(response));
    }
    const parsed = SourceUpgradeSchema.safeParse(await response.json());
    if (!parsed.success) {
      throw new Error("Installation coordinator returned an invalid source-upgrade record.");
    }
    if (parsed.data.sourceCommit.toLowerCase() !== commit) {
      throw new Error(
        `Installation coordinator created upgrade ${parsed.data.id} for ${parsed.data.sourceCommit}, expected ${commit}.`,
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
    let servedInterface: string;
    if (options.verifyServedInterface) {
      const verified = await options.verifyServedInterface({
        commit: effectiveCommit,
        requestId,
        signal: inspectSignal,
      });
      if (!verified || !verified.trim()) {
        return {
          kind: "failed",
          reason: "Served interface verification did not confirm the installed commit.",
        };
      }
      servedInterface = verified.trim();
    } else {
      const resolved = await resolveServedInterfaceFromUpdateStatus({
        base,
        token,
        fetchImpl,
        installedCommit: effectiveCommit,
        signal: inspectSignal,
      });
      if (!resolved.ok) return { kind: "failed", reason: resolved.reason };
      servedInterface = resolved.servedInterface;
    }
    return {
      kind: "installed",
      installedCommit: effectiveCommit,
      servedInterface,
      summary: record.detail || `Installed commit ${effectiveCommit}.`,
    };
  }

  async function inspectInstallRequest(input: {
    requestId: string;
    signal: AbortSignal;
  }): Promise<DeliveryInstallStatus> {
    const requestId = input.requestId.trim();
    if (!UUID_RE.test(requestId)) {
      return { kind: "failed", reason: `Invalid source upgrade requestId "${input.requestId}".` };
    }
    const inspectSignal = AbortSignal.any([input.signal, AbortSignal.timeout(timeoutMs)]);
    const response = await fetchImpl(
      new URL(`/api/installation/source-upgrades/${requestId}`, base),
      {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
        redirect: "error",
        signal: inspectSignal,
      },
    );
    if (!response.ok) {
      return { kind: "failed", reason: await extractCoordinatorError(response) };
    }
    const parsed = SourceUpgradeSchema.safeParse(await response.json());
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
        reason: `Coordinator returned upgrade ${record.id} when inspecting ${requestId}.`,
      };
    }

    switch (record.status) {
      case "pending":
      case "approved":
      case "running":
        return {
          kind: "pending",
          reason: record.detail || `Source upgrade ${requestId} is ${record.status}.`,
        };
      case "rejected":
        return {
          kind: "rejected",
          reason: record.detail || `Source upgrade ${requestId} was rejected.`,
        };
      case "cancelled":
        return {
          kind: "superseded",
          reason: record.detail || `Source upgrade ${requestId} was cancelled.`,
        };
      case "failed":
        return {
          kind: "failed",
          reason: record.detail || `Source upgrade ${requestId} failed.`,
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
