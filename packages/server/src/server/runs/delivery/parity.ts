import { appendFile, lstat, mkdir, readFile, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve as resolvePath } from "node:path";
import { z } from "zod";

import { stepAt } from "../engine/decide.js";
import type { SavedGraph } from "../graph/schema.js";
import type { Move } from "../record/moves.js";
import { DELIVERY_STEP_NAMES, type DeliveryStage } from "./graphs.js";

/**
 * Delivery-stage evidence parity comparator and durable ledger.
 * Each delivery stage (1..4) must match Builds' real delivery evidence across
 * 5 consecutive distinct deliveries on the exact `(graphId, graphVersion, stage)`
 * before the previous delivery path is retired.
 */

export const REQUIRED_DELIVERY_STAGE_MATCHES = 5;

const SHA_40 = /^[0-9a-f]{40}$/u;

export interface DeliveryEvidence {
  /** Unique delivery identifier (e.g. PR number + head commit or Builds receipt ID). */
  deliveryKey: string;
  branch: string;
  head: string;
  pr: number;
  checksPassed: boolean;
  mergeCommit: string;
  installedCommit: string | null;
  servedInterface: string | null;
  /** Non-null on Stage 4 when the tracked installation coordinator recorded an approval receipt. */
  installRequestId?: string | null;
}

export interface RunDeliveryEvidence {
  ended: boolean;
  endName: string | null;
  branch: string | null;
  head: string | null;
  pr: number | null;
  checksPassed: boolean;
  checksWaitPr: number | null;
  checksWaitHead: string | null;
  prMergeWaitPassed: boolean;
  mergeWaitPr: number | null;
  mergeActionPassed: boolean;
  installAndVerifyPassed: boolean;
  installActionPassed: boolean;
  verifyDeliveryPassed: boolean;
  mergeCommit: string | null;
  installedCommit: string | null;
  servedInterface: string | null;
  installRequestId: string | null;
}

export interface DeliveryParityComparison {
  matched: boolean;
  differences: string[];
}

export const DeliveryParityEntrySchema = z
  .strictObject({
    recordedAt: z.string().trim().min(1),
    stage: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
    graphId: z.string().trim().min(1),
    graphVersion: z.number().int().positive(),
    runId: z.string().trim().min(1),
    deliveryKey: z.string().trim().min(1),
    matched: z.boolean(),
    differences: z.array(z.string().trim().min(1)),
  })
  .refine(
    (entry) => (entry.matched ? entry.differences.length === 0 : entry.differences.length > 0),
    { message: "matched=true requires empty differences; matched=false requires at least one." },
  );
export type DeliveryParityEntry = z.infer<typeof DeliveryParityEntrySchema>;

export interface DeliveryStageQualification {
  stage: DeliveryStage;
  graphId: string;
  graphVersion: number;
  requiredMatches: number;
  consecutiveDistinctMatches: number;
  qualified: boolean;
  lastMismatch: { deliveryKey: string; differences: string[]; recordedAt: string } | null;
  entriesCount: number;
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asSha40(value: unknown): string | null {
  const text = asNonEmptyString(value)?.toLowerCase() ?? null;
  return text && SHA_40.test(text) ? text : null;
}

function asPositiveInt(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^[1-9]\d{0,8}$/u.test(value.trim())) {
    return Number(value.trim());
  }
  return null;
}

interface WaitTargets {
  checks: { pr: number | null; head: string | null } | null;
  mergeWaitPr: number | null;
}

function matchesPreparedIdentity(
  state: RunDeliveryEvidence,
  pr: number | null,
  head: string | null,
): boolean {
  return state.pr !== null && state.head !== null && pr === state.pr && head === state.head;
}

function applyPreMergeStepMove(
  stepName: string,
  outcome: string,
  values: Readonly<Record<string, unknown>>,
  carriedValues: Readonly<Record<string, unknown>>,
  waitTargets: WaitTargets,
  state: RunDeliveryEvidence,
): boolean {
  if (
    (stepName === DELIVERY_STEP_NAMES.prepareStage1 ||
      stepName === DELIVERY_STEP_NAMES.preparePr) &&
    outcome === "ready"
  ) {
    state.branch = asNonEmptyString(values.branch);
    state.head = asSha40(values.head);
    state.pr = asPositiveInt(values.pr);
    return true;
  }
  if (stepName === DELIVERY_STEP_NAMES.deliverStage1 && outcome === "delivered") {
    state.mergeCommit = asSha40(values.merge_commit);
    state.installedCommit = asSha40(values.installed_commit);
    state.servedInterface = asNonEmptyString(values.served_interface);
    return true;
  }
  if (stepName === DELIVERY_STEP_NAMES.waitChecks && outcome === "passed") {
    const target = waitTargets.checks ?? {
      pr: asPositiveInt(carriedValues.pr),
      head: asSha40(carriedValues.head),
    };
    waitTargets.checks = null;
    state.checksWaitPr = target.pr;
    state.checksWaitHead = target.head;
    state.checksPassed = matchesPreparedIdentity(state, target.pr, target.head);
    return true;
  }
  return false;
}

function applyPostMergeStepMove(
  stepName: string,
  outcome: string,
  values: Readonly<Record<string, unknown>>,
  carriedValues: Readonly<Record<string, unknown>>,
  waitTargets: WaitTargets,
  state: RunDeliveryEvidence,
): void {
  if (stepName === DELIVERY_STEP_NAMES.mergeAndInstall && outcome === "merged") {
    state.mergeCommit = asSha40(values.merge_commit);
    state.installedCommit = asSha40(values.installed_commit);
    state.servedInterface = asNonEmptyString(values.served_interface);
    return;
  }
  if (stepName === DELIVERY_STEP_NAMES.waitMerged && outcome === "passed") {
    const targetPr = waitTargets.mergeWaitPr ?? asPositiveInt(carriedValues.pr);
    waitTargets.mergeWaitPr = null;
    state.mergeWaitPr = targetPr;
    state.prMergeWaitPassed = state.pr !== null && targetPr === state.pr;
    return;
  }
  if (stepName === DELIVERY_STEP_NAMES.mergeAction && outcome === "merged") {
    state.mergeActionPassed = matchesPreparedIdentity(
      state,
      asPositiveInt(carriedValues.pr),
      asSha40(carriedValues.head),
    );
    if (state.mergeActionPassed) {
      state.mergeCommit = asSha40(values.merge_commit);
    }
    return;
  }
  if (stepName === DELIVERY_STEP_NAMES.installAndVerify && outcome === "installed") {
    state.installAndVerifyPassed = true;
    state.installedCommit = asSha40(values.installed_commit);
    state.servedInterface = asNonEmptyString(values.served_interface);
    return;
  }
  if (stepName === DELIVERY_STEP_NAMES.installAction && outcome === "installed") {
    state.installActionPassed = true;
    state.installedCommit = asSha40(values.installed_commit);
    state.servedInterface = asNonEmptyString(values.served_interface);
    state.installRequestId = asNonEmptyString(values.install_request_id);
    return;
  }
  if (stepName === DELIVERY_STEP_NAMES.verifyDelivery && outcome === "verified") {
    state.verifyDeliveryPassed = true;
  }
}

function applyAuthoritativeStepMove(
  stepName: string,
  outcome: string,
  values: Readonly<Record<string, unknown>>,
  carriedValues: Readonly<Record<string, unknown>>,
  waitTargets: WaitTargets,
  state: RunDeliveryEvidence,
): void {
  if (applyPreMergeStepMove(stepName, outcome, values, carriedValues, waitTargets, state)) return;
  applyPostMergeStepMove(stepName, outcome, values, carriedValues, waitTargets, state);
}

/**
 * Extracts structured delivery evidence from a completed or in-progress run's append-only moves.
 * Reads each field exclusively from its authoritative step and success outcome, tracks carried
 * step values so signal waits and merges must bind to the prepared PR and head, and resets
 * superseded preparation/check/merge evidence across Repeat `again` boundaries.
 */
export function extractRunDeliveryEvidence(
  graph: SavedGraph,
  moves: readonly Move[],
): RunDeliveryEvidence {
  const state: RunDeliveryEvidence = {
    ended: false,
    endName: null,
    branch: null,
    head: null,
    pr: null,
    checksPassed: false,
    checksWaitPr: null,
    checksWaitHead: null,
    prMergeWaitPassed: false,
    mergeWaitPr: null,
    mergeActionPassed: false,
    installAndVerifyPassed: false,
    installActionPassed: false,
    verifyDeliveryPassed: false,
    mergeCommit: null,
    installedCommit: null,
    servedInterface: null,
    installRequestId: null,
  };
  let carriedValues: Record<string, unknown> = {};
  const waitTargets: WaitTargets = { checks: null, mergeWaitPr: null };

  for (const move of moves) {
    if (move.move === "ended") {
      state.ended = true;
      state.endName = move.end;
      continue;
    }
    if (move.move === "again") {
      // A new Repeat try supersedes earlier preparation, checks, and merge outcomes.
      state.branch = null;
      state.head = null;
      state.pr = null;
      state.checksPassed = false;
      state.checksWaitPr = null;
      state.checksWaitHead = null;
      state.prMergeWaitPassed = false;
      state.mergeWaitPr = null;
      state.mergeActionPassed = false;
      state.installAndVerifyPassed = false;
      state.installActionPassed = false;
      state.verifyDeliveryPassed = false;
      state.mergeCommit = null;
      state.installedCommit = null;
      state.servedInterface = null;
      state.installRequestId = null;
      carriedValues = {};
      waitTargets.checks = null;
      waitTargets.mergeWaitPr = null;
      continue;
    }
    if (move.move === "started") {
      const step = stepAt(graph, move.ticket.place);
      if (step?.name === DELIVERY_STEP_NAMES.waitChecks) {
        waitTargets.checks = {
          pr: asPositiveInt(carriedValues.pr),
          head: asSha40(carriedValues.head),
        };
      } else if (step?.name === DELIVERY_STEP_NAMES.waitMerged) {
        waitTargets.mergeWaitPr = asPositiveInt(carriedValues.pr);
      }
      continue;
    }
    if (move.move !== "finished") continue;
    const step = stepAt(graph, move.ticket.place);
    if (!step) continue;
    applyAuthoritativeStepMove(
      step.name,
      move.outcome,
      move.result.values,
      carriedValues,
      waitTargets,
      state,
    );
    carriedValues = { ...carriedValues, ...move.result.values };
  }

  return state;
}

function compareCoreDeliveryFields(
  expected: DeliveryEvidence,
  observed: RunDeliveryEvidence,
  differences: string[],
): void {
  if (!observed.ended || observed.endName !== "Done") {
    differences.push(
      `Run did not end cleanly with "Done" (ended=${observed.ended}, end=${observed.endName ?? "none"}).`,
    );
  }
  if (observed.branch !== expected.branch) {
    differences.push(
      `Branch mismatch: expected "${expected.branch}", got "${observed.branch ?? ""}".`,
    );
  }
  if (observed.head !== expected.head.toLowerCase()) {
    differences.push(
      `Head commit mismatch: expected ${expected.head}, got ${observed.head ?? "none"}.`,
    );
  }
  if (observed.pr !== expected.pr) {
    differences.push(`PR number mismatch: expected #${expected.pr}, got ${observed.pr ?? "none"}.`);
  }
  if (observed.mergeCommit !== expected.mergeCommit.toLowerCase()) {
    differences.push(
      `Merge commit mismatch: expected ${expected.mergeCommit}, got ${observed.mergeCommit ?? "none"}.`,
    );
  }
  if (
    expected.installedCommit !== null &&
    observed.installedCommit !== expected.installedCommit.toLowerCase()
  ) {
    differences.push(
      `Installed commit mismatch: expected ${expected.installedCommit}, got ${observed.installedCommit ?? "none"}.`,
    );
  }
  if (expected.servedInterface !== null && observed.servedInterface !== expected.servedInterface) {
    differences.push(
      `Served interface mismatch: expected "${expected.servedInterface}", got "${observed.servedInterface ?? ""}".`,
    );
  }
}

function compareStageRequirements(
  expected: DeliveryEvidence,
  observed: RunDeliveryEvidence,
  stage: DeliveryStage,
  differences: string[],
): void {
  if (stage >= 2 && (!expected.checksPassed || !observed.checksPassed)) {
    differences.push("Stage 2+ requires the engine's required-checks wait to pass.");
  }
  if (stage === 2 && !observed.prMergeWaitPassed) {
    const mismatchDetail =
      observed.mergeWaitPr !== null && observed.pr !== null && observed.mergeWaitPr !== observed.pr
        ? ` (wait targeted #${observed.mergeWaitPr} instead of prepared #${observed.pr})`
        : "";
    differences.push(
      `Stage 2 requires the engine's pull-request-merged wait to pass for the prepared PR${mismatchDetail}.`,
    );
  }
  if (stage >= 3 && !observed.mergeActionPassed) {
    differences.push("Stage 3+ requires the built-in merge action to confirm the merge.");
  }
  if (stage === 3 && !observed.installAndVerifyPassed) {
    differences.push('Stage 3 requires Install and verify to finish with outcome "installed".');
  }
  if (stage === 4) {
    compareStage4Requirements(expected, observed, differences);
  }
}

function compareStage4Requirements(
  expected: DeliveryEvidence,
  observed: RunDeliveryEvidence,
  differences: string[],
): void {
  if (!observed.installActionPassed) {
    differences.push("Stage 4 requires the tracked delivery-install-request action to complete.");
  }
  if (!observed.verifyDeliveryPassed) {
    differences.push('Stage 4 requires Verify delivery to finish with outcome "verified".');
  }
  const expectedRequestId = asNonEmptyString(expected.installRequestId);
  if (!expectedRequestId) {
    differences.push("Stage 4 requires a non-empty tracked installation coordinator request ID.");
  } else if (observed.installRequestId !== expectedRequestId) {
    differences.push(
      `Install request ID mismatch: expected "${expectedRequestId}", got "${observed.installRequestId ?? ""}".`,
    );
  }
}

/** Compares Builds' verified delivery receipt against what the delivery graph run recorded. */
export function compareDeliveryStageEvidence(
  expected: DeliveryEvidence,
  observed: RunDeliveryEvidence,
  stage: DeliveryStage,
): DeliveryParityComparison {
  const differences: string[] = [];
  compareCoreDeliveryFields(expected, observed, differences);
  compareStageRequirements(expected, observed, stage, differences);
  return { matched: differences.length === 0, differences };
}

/**
 * Evaluates consecutive distinct matched deliveries for the exact `(graphId, graphVersion, stage)`.
 * Any mismatch resets the streak; duplicate delivery keys within a streak count only once.
 */
export function evaluateDeliveryStageQualification(
  entries: readonly DeliveryParityEntry[],
  target: { stage: DeliveryStage; graphId: string; graphVersion: number },
): DeliveryStageQualification {
  const relevant = entries.filter(
    (entry) =>
      entry.stage === target.stage &&
      entry.graphId === target.graphId &&
      entry.graphVersion === target.graphVersion,
  );
  const seenKeysInStreak = new Set<string>();
  let lastMismatch: DeliveryStageQualification["lastMismatch"] = null;

  for (const entry of relevant) {
    const key = entry.deliveryKey.trim();
    const semanticallyMatched = entry.matched && entry.differences.length === 0 && key.length > 0;
    if (semanticallyMatched) {
      seenKeysInStreak.add(key);
    } else {
      seenKeysInStreak.clear();
      lastMismatch = {
        deliveryKey: key || entry.deliveryKey,
        differences:
          entry.differences.length > 0
            ? entry.differences
            : ["Contradictory or malformed parity entry."],
        recordedAt: entry.recordedAt,
      };
    }
  }

  const consecutiveDistinctMatches = seenKeysInStreak.size;
  return {
    stage: target.stage,
    graphId: target.graphId,
    graphVersion: target.graphVersion,
    requiredMatches: REQUIRED_DELIVERY_STAGE_MATCHES,
    consecutiveDistinctMatches,
    qualified: consecutiveDistinctMatches >= REQUIRED_DELIVERY_STAGE_MATCHES,
    lastMismatch,
    entriesCount: relevant.length,
  };
}

async function assertNotSymlinkIfPresent(filePath: string): Promise<void> {
  try {
    const info = await lstat(filePath);
    if (info.isSymbolicLink()) {
      throw new Error(`Refusing symlinked delivery parity path: ${filePath}`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return;
    throw error;
  }
}

export function deliveryParityLogPath(paseoHome: string, stage: DeliveryStage): string {
  return join(paseoHome, "delivery-graph", "parity", `stage-${stage}.jsonl`);
}

/** Reads every recorded parity entry for a stage, failing closed on symlinks or damaged lines. */
export async function readDeliveryParityLog(
  paseoHome: string,
  stage: DeliveryStage,
): Promise<DeliveryParityEntry[]> {
  const dir = join(paseoHome, "delivery-graph");
  const parityDir = join(dir, "parity");
  const filePath = deliveryParityLogPath(paseoHome, stage);
  await assertNotSymlinkIfPresent(dir);
  await assertNotSymlinkIfPresent(parityDir);
  await assertNotSymlinkIfPresent(filePath);

  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    throw error;
  }

  if (raw.length > 0 && !raw.endsWith("\n")) {
    throw new Error(`Damaged delivery parity log (missing trailing newline) in ${filePath}.`);
  }

  const entries: DeliveryParityEntry[] = [];
  const lines = raw.slice(0, -1).split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (!line.trim()) {
      throw new Error(`Damaged delivery parity log (blank line ${index + 1}) in ${filePath}.`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error(`Damaged delivery parity log at line ${index + 1} in ${filePath}.`);
    }
    const validated = DeliveryParityEntrySchema.safeParse(parsed);
    if (!validated.success || validated.data.stage !== stage) {
      throw new Error(`Invalid delivery parity entry at line ${index + 1} in ${filePath}.`);
    }
    entries.push(validated.data);
  }
  return entries;
}

const orderTails = new Map<DeliveryStage, Promise<void>>();
const ledgerWriteTails = new Map<string, Promise<void>>();

export interface AppendParityOptions {
  /** Optional hook invoked before canonicalizing `paseoHome`, used to test delayed path lookups. */
  beforeCanonicalize?: () => Promise<void>;
}

/**
 * Reserves strict FIFO ordering synchronously before any `await`, resolves the canonical ledger
 * path inside that reservation, and enqueues the ledger transaction onto the canonical path lock
 * before releasing the reservation so a faster concurrent lookup cannot overtake an earlier caller.
 */
async function withCanonicalLedgerTurn<T>(
  stage: DeliveryStage,
  resolveKey: () => Promise<string>,
  work: () => Promise<T>,
): Promise<T> {
  const prevOrder = orderTails.get(stage) ?? Promise.resolve();
  let releaseOrder = () => {};
  const orderGate = new Promise<void>((resolve) => {
    releaseOrder = resolve;
  });
  const orderTail = prevOrder.then(
    () => orderGate,
    () => orderGate,
  );
  orderTails.set(stage, orderTail);

  let prevLedger: Promise<void>;
  let ledgerTail: Promise<void>;
  let releaseLedger = () => {};
  let lockKey = "";
  try {
    await prevOrder;
    lockKey = await resolveKey();
    prevLedger = ledgerWriteTails.get(lockKey) ?? Promise.resolve();
    const ledgerGate = new Promise<void>((resolve) => {
      releaseLedger = resolve;
    });
    ledgerTail = prevLedger.then(
      () => ledgerGate,
      () => ledgerGate,
    );
    ledgerWriteTails.set(lockKey, ledgerTail);
  } finally {
    releaseOrder();
    if (orderTails.get(stage) === orderTail) orderTails.delete(stage);
  }

  await prevLedger;
  try {
    return await work();
  } finally {
    releaseLedger();
    if (ledgerWriteTails.get(lockKey) === ledgerTail) ledgerWriteTails.delete(lockKey);
  }
}

async function canonicalizePath(targetPath: string): Promise<string> {
  const resolved = resolvePath(targetPath);
  const suffix: string[] = [];
  let current = resolved;
  while (true) {
    try {
      const real = await realpath(current);
      return suffix.length > 0 ? join(real, ...suffix.toReversed()) : real;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
        return resolved;
      }
      const parent = dirname(current);
      if (parent === current) return resolved;
      suffix.push(basename(current));
      current = parent;
    }
  }
}

/** Appends one validated parity entry inside a FIFO-reserved, canonical-path-serialized transaction. */
export async function appendDeliveryParityEntry(
  paseoHome: string,
  entry: DeliveryParityEntry,
  options?: AppendParityOptions,
): Promise<DeliveryParityEntry[]> {
  const validated = DeliveryParityEntrySchema.parse(entry);
  const filePath = deliveryParityLogPath(paseoHome, validated.stage);
  return withCanonicalLedgerTurn(
    validated.stage,
    async () => {
      if (options?.beforeCanonicalize) {
        await options.beforeCanonicalize();
      }
      const canonicalHome = await canonicalizePath(paseoHome);
      return deliveryParityLogPath(canonicalHome, validated.stage);
    },
    async () => {
      const existing = await readDeliveryParityLog(paseoHome, validated.stage);
      await mkdir(dirname(filePath), { recursive: true });
      await assertNotSymlinkIfPresent(join(paseoHome, "delivery-graph"));
      await assertNotSymlinkIfPresent(dirname(filePath));
      await assertNotSymlinkIfPresent(filePath);
      await appendFile(filePath, `${JSON.stringify(validated)}\n`, "utf8");
      return [...existing, validated];
    },
  );
}
