import { z } from "zod";

import type { CheckoutPort } from "../../factory/lean/delivery/adapters.js";
import {
  RELEASE_ENV,
  type ArtifactEvidenceRequest,
  type BranchEvidencePort,
  type DeliveryCheckoutPort,
  type DeliveryStepAdapter,
} from "../../factory/lean/delivery/executor.js";
import type {
  CheckMainResult,
  DeployVerifyResult,
  PublishTagResult,
  ReleaseActionPorts,
  WriteRecordsResult,
} from "./actions.js";

/**
 * Real disconnected adapters implementing `ReleaseActionPorts` for Milestone 8 release graphs
 * (Beta, Promote, Roll back) on top of Lean's existing delivery checkout and step adapters
 * (`factory/lean/delivery/adapters.ts`), leaving `factory/lean/delivery/executor.ts` untouched.
 *
 * Safety invariants:
 * - Static recipe commands only (legacy `{version}` / `{commit}` placeholders are refused); release
 *   values pass strictly via `VORTEO_RELEASE_*` environment variables.
 * - Deploy verification relies on the verify step's JSON report plus custody-checked
 *   `artifactEvidence` (when configured), never deploy exit code alone.
 * - Any timed-out / signalled step or unconfirmed Git push maps to `{ kind: "unknown" }` so the
 *   graph routes to explicit owner resolution instead of retrying automatically.
 * - Tags are created and pushed atomically without force; conflicting tags fail closed.
 * - Remains disconnected from `openGraphRuns` and `bootstrap.ts` until qualification completes.
 */

const SHA_40 = /^[0-9a-f]{40}$/u;
const LEGACY_PLACEHOLDER =
  /\{(?:version|commit|artifact|previousVersion|targetVersion|number|target)\}/u;
const SAFE_TAG_SEGMENT_RE = /^[A-Za-z0-9._-]+$/u;

const checkoutLocks = new WeakMap<object, Promise<void>>();
const preparedCheckoutCommits = new WeakMap<object, string | null>();

async function withCheckoutTurn<T>(checkout: object, work: () => Promise<T>): Promise<T> {
  const prev = checkoutLocks.get(checkout) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => current);
  checkoutLocks.set(checkout, tail);
  await prev;
  try {
    return await work();
  } finally {
    release();
    if (checkoutLocks.get(checkout) === tail) {
      checkoutLocks.delete(checkout);
    }
  }
}

async function prepareTrackedCheckout(
  checkout: Pick<DeliveryCheckoutPort, "prepare">,
  input: { commit: string; records: readonly string[]; importTags: readonly string[] },
): Promise<{ head: string } | { notStarted: string }> {
  preparedCheckoutCommits.set(checkout, null);
  const prepared = await checkout.prepare({
    commit: input.commit,
    records: [...input.records],
    importTags: input.importTags,
  });
  if ("head" in prepared) {
    preparedCheckoutCommits.set(checkout, normalizeSha40(prepared.head));
  }
  return prepared;
}

const VerifyReportSchema = z.strictObject({
  version: z.string().min(1),
  commit: z.string().regex(SHA_40).nullable().optional(),
  artifact: z.string().min(1).nullable().optional(),
});

export interface ReleaseMainGuardAdapterOptions {
  branch: Pick<BranchEvidencePort, "head">;
}

export interface ReleaseDeployVerifyAdapterOptions {
  checkout: Pick<DeliveryCheckoutPort, "prepare" | "artifactEvidence">;
  stepAdapter: DeliveryStepAdapter;
  records: readonly string[];
  importTags?: readonly string[];
  /** Static recipe deploy command (must not contain legacy `{version}` placeholders). */
  deployCommand: string;
  /** Static recipe verify command (must print a final JSON ReleaseReport line). */
  verifyCommand: string;
  timeoutMs: number;
  heavy?: boolean;
  outputPathFor(input: { idempotencyKey: string; phase: "deploy" | "verify" }): string;
  artifactRequestFor?(input: {
    commit: string;
    version: string;
    verifyArtifact: string | null;
  }): ArtifactEvidenceRequest | null;
  authorizeLaunch?(input: {
    idempotencyKey: string;
    phase: "deploy" | "verify";
    commit: string;
    version: string;
  }): Promise<boolean>;
  onSpawned?(input: {
    idempotencyKey: string;
    phase: "deploy" | "verify";
    pid: number;
  }): Promise<void>;
}

export interface ReleaseTagPublisherAdapterOptions {
  checkout: Pick<DeliveryCheckoutPort, "prepare" | "tag" | "tags" | "pushTags">;
  /**
   * Optional verified checkout reader (e.g. `createVerifiedCheckout`) checked before falling back
   * to `checkout.prepare`, so pending append-only release record rows in a shared checkout are
   * preserved across deploy -> tag -> records.
   */
  verifiedCheckout?: CheckoutPort;
  records: readonly string[];
  importTags?: readonly string[];
  /** Maps release version to exact immutable Git tag name (e.g. `release-26.12.2701-beta`). */
  tagNameFor(version: string): string;
  authorizeTagPush?(input: {
    idempotencyKey: string;
    commit: string;
    version: string;
    tags: readonly { name: string; object: string }[];
  }): Promise<boolean>;
}

export interface ReleaseRecordsAdapterOptions {
  checkout: Pick<DeliveryCheckoutPort, "commitRecords">;
  branch: Pick<BranchEvidencePort, "head">;
  records: readonly string[];
  messageFor?(input: { version: string; runId: string; tagName: string | null }): string;
  authorizeRecordsPush?(input: {
    idempotencyKey: string;
    commit: string;
    parent: string;
    expectedHead: string;
    replaces?: string;
  }): Promise<boolean>;
}

export interface ReleaseActionPortsOptions {
  mainGuard: ReleaseMainGuardAdapterOptions;
  deployVerify: ReleaseDeployVerifyAdapterOptions;
  tagPublisher: ReleaseTagPublisherAdapterOptions;
  records: ReleaseRecordsAdapterOptions;
}

function normalizeSha40(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  return SHA_40.test(trimmed) ? trimmed : null;
}

function isSafeTagName(name: string): boolean {
  if (!name || name === "@" || name.startsWith("-") || name.startsWith("/") || name.endsWith("/")) {
    return false;
  }
  if (name.includes("..") || name.includes("@{") || name.includes("//")) return false;
  const segments = name.split("/");
  for (const segment of segments) {
    if (!segment || !SAFE_TAG_SEGMENT_RE.test(segment)) return false;
    if (segment.startsWith(".") || segment.endsWith(".") || segment.endsWith(".lock")) {
      return false;
    }
  }
  return true;
}

function parseVerifyReport(stdout: string): z.infer<typeof VerifyReportSchema> | null {
  const lines = stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const last = lines.at(-1);
  if (!last) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(last);
  } catch {
    return null;
  }
  const validated = VerifyReportSchema.safeParse(parsed);
  return validated.success ? validated.data : null;
}

async function raceWithAbort<T>(
  work: Promise<T>,
  signal: AbortSignal,
): Promise<{ aborted: true } | { aborted: false; value: T }> {
  if (signal.aborted) {
    void work.catch(() => undefined);
    return { aborted: true };
  }
  let onAbort = () => {};
  const aborted = new Promise<{ aborted: true }>((resolve) => {
    onAbort = () => resolve({ aborted: true });
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const result = await Promise.race([
      work.then((value) => ({ aborted: false as const, value })),
      aborted,
    ]);
    if (result.aborted) {
      void work.catch(() => undefined);
    }
    return result;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/** Read-only guard checking whether the default branch still points at `expectedCommit`. */
export function createReleaseMainGuardAdapter(
  options: ReleaseMainGuardAdapterOptions,
): ReleaseActionPorts["checkMainUnmoved"] {
  return async ({ expectedCommit: rawExpected, signal }): Promise<CheckMainResult> => {
    const expectedCommit = normalizeSha40(rawExpected);
    if (!expectedCommit) {
      return { kind: "failed", reason: `Invalid expectedCommit "${rawExpected}".` };
    }
    if (signal.aborted) {
      return { kind: "failed", reason: "Main-branch check was cancelled." };
    }
    const raced = await raceWithAbort(options.branch.head(), signal);
    if (raced.aborted || signal.aborted) {
      return { kind: "failed", reason: "Main-branch check was cancelled." };
    }
    const currentHead = normalizeSha40(raced.value);
    if (!currentHead) {
      return {
        kind: "failed",
        reason: `Branch evidence returned invalid head commit "${raced.value}".`,
      };
    }
    if (currentHead !== expectedCommit) {
      return {
        kind: "moved",
        reason: `Default branch moved to ${currentHead} (expected ${expectedCommit}).`,
      };
    }
    return {
      kind: "unmoved",
      summary: `Default branch remains at ${expectedCommit}.`,
    };
  };
}

function validateDeployOptions(options: ReleaseDeployVerifyAdapterOptions): void {
  if (!options.deployCommand.trim() || !options.verifyCommand.trim()) {
    throw new Error("Deploy and verify commands must be non-empty static recipe strings.");
  }
  if (
    LEGACY_PLACEHOLDER.test(options.deployCommand) ||
    LEGACY_PLACEHOLDER.test(options.verifyCommand)
  ) {
    throw new Error(
      "Legacy command placeholders are refused; pass release values through VORTEO_RELEASE_* env vars.",
    );
  }
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0) {
    throw new Error("Release step timeoutMs must be a positive number.");
  }
}

async function runDeployOrVerifyPhase(
  options: ReleaseDeployVerifyAdapterOptions,
  input: {
    phase: "deploy" | "verify";
    command: string;
    heavy: boolean;
    idempotencyKey: string;
    commit: string;
    version: string;
    env: Record<string, string>;
  },
): Promise<{ ok: true; stdout: string } | { ok: false; result: DeployVerifyResult }> {
  const output = await options.stepAdapter.run({
    commit: input.commit,
    command: input.command,
    env: input.env,
    records: [...options.records],
    heavy: input.heavy,
    timeoutMs: options.timeoutMs,
    outputPath: options.outputPathFor({ idempotencyKey: input.idempotencyKey, phase: input.phase }),
    authorizeLaunch: async () =>
      options.authorizeLaunch
        ? options.authorizeLaunch({
            idempotencyKey: input.idempotencyKey,
            phase: input.phase,
            commit: input.commit,
            version: input.version,
          })
        : true,
    onSpawned: async (pid) => {
      await options.onSpawned?.({
        idempotencyKey: input.idempotencyKey,
        phase: input.phase,
        pid,
      });
    },
  });
  if (output === null) {
    const label = input.phase === "deploy" ? "Deploy" : "Verify";
    return {
      ok: false,
      result: {
        kind: "unknown",
        reason: `${label} step outcome is unknown (timed out or ended by signal); inspect deployment before retrying.`,
      },
    };
  }
  if ("notStarted" in output) {
    return { ok: false, result: { kind: "failed", reason: output.notStarted } };
  }
  if (output.exitCode !== 0) {
    const label = input.phase === "deploy" ? "Deploy" : "Verify";
    return {
      ok: false,
      result: { kind: "failed", reason: `${label} command exited with code ${output.exitCode}.` },
    };
  }
  return { ok: true, stdout: output.stdout };
}

/**
 * Adapts `DeliveryCheckoutPort` + `DeliveryStepAdapter` to `ReleaseActionPorts["deployAndVerify"]`.
 * Runs deploy then verify in the daemon-owned checkout at the exact commit, validates the verify
 * JSON report, and reads custody-checked `artifactEvidence` when configured.
 */
export function createReleaseDeployVerifyAdapter(
  options: ReleaseDeployVerifyAdapterOptions,
): ReleaseActionPorts["deployAndVerify"] {
  validateDeployOptions(options);
  const importTags = options.importTags ?? [];

  return async ({
    idempotencyKey,
    commit: rawCommit,
    version: rawVersion,
  }): Promise<DeployVerifyResult> => {
    const commit = normalizeSha40(rawCommit);
    const version = rawVersion.trim();
    if (!commit || !version) {
      return { kind: "failed", reason: "Deploy and verify requires a 40-char commit and version." };
    }
    return withCheckoutTurn(options.checkout, async () => {
      const prepared = await prepareTrackedCheckout(options.checkout, {
        commit,
        records: options.records,
        importTags,
      });
      if ("notStarted" in prepared) {
        return { kind: "failed", reason: prepared.notStarted };
      }
      if (normalizeSha40(prepared.head) !== commit) {
        return {
          kind: "failed",
          reason: `Prepared release checkout is at ${prepared.head}, not ${commit}.`,
        };
      }

      const env: Record<string, string> = {
        [RELEASE_ENV.commit]: commit,
        [RELEASE_ENV.version]: version,
      };
      const deployPhase = await runDeployOrVerifyPhase(options, {
        phase: "deploy",
        command: options.deployCommand,
        heavy: options.heavy ?? true,
        idempotencyKey,
        commit,
        version,
        env,
      });
      if (!deployPhase.ok) return deployPhase.result;

      const verifyPhase = await runDeployOrVerifyPhase(options, {
        phase: "verify",
        command: options.verifyCommand,
        heavy: false,
        idempotencyKey,
        commit,
        version,
        env,
      });
      if (!verifyPhase.ok) return verifyPhase.result;

      const report = parseVerifyReport(verifyPhase.stdout);
      if (!report) {
        return {
          kind: "failed",
          reason: "Verify step did not emit a valid JSON release report on its final line.",
        };
      }
      if (report.version !== version) {
        return {
          kind: "failed",
          reason: `Verify report version "${report.version}" does not match expected "${version}".`,
        };
      }
      if (report.commit && report.commit.toLowerCase() !== commit) {
        return {
          kind: "failed",
          reason: `Verify report commit ${report.commit} does not match expected ${commit}.`,
        };
      }

      const artifactReq = options.artifactRequestFor?.({
        commit,
        version,
        verifyArtifact: report.artifact ?? null,
      });
      if (artifactReq) {
        if (!report.artifact || artifactReq.artifact !== report.artifact) {
          return {
            kind: "failed",
            reason: `Artifact custody request "${artifactReq.artifact}" does not match verified artifact "${report.artifact ?? ""}".`,
          };
        }
        const evidence = await options.checkout.artifactEvidence(artifactReq);
        if ("notStarted" in evidence) {
          return { kind: "failed", reason: evidence.notStarted };
        }
        return {
          kind: "verified",
          artifactDigest: `sha256:${evidence.digest}`,
          summary: `Deployed and verified ${version} (${commit.slice(0, 12)}) with frozen artifact digest.`,
        };
      }
      if (!report.artifact) {
        return {
          kind: "failed",
          reason: "Verify report did not include an artifact identifier or digest.",
        };
      }
      return {
        kind: "verified",
        artifactDigest: report.artifact,
        summary: `Deployed and verified ${version} (${commit.slice(0, 12)}).`,
      };
    });
  };
}

async function ensureCheckoutReadyForTag(
  options: ReleaseTagPublisherAdapterOptions,
  commit: string,
  importTags: readonly string[],
): Promise<string | null> {
  if (options.verifiedCheckout) {
    const verified = await options.verifiedCheckout.at({
      commit,
      records: [...options.records],
    });
    if ("head" in verified && normalizeSha40(verified.head) === commit) {
      preparedCheckoutCommits.set(options.checkout, commit);
      return null;
    }
  } else if (preparedCheckoutCommits.get(options.checkout) === commit) {
    return null;
  }

  const prepared = await prepareTrackedCheckout(options.checkout, {
    commit,
    records: options.records,
    importTags,
  });
  if ("notStarted" in prepared) return prepared.notStarted;
  if (normalizeSha40(prepared.head) !== commit) {
    return `Prepared release checkout is at ${prepared.head}, not ${commit}.`;
  }
  return null;
}

/**
 * Adapts `DeliveryCheckoutPort` atomic tag creation and push to `ReleaseActionPorts["publishTag"]`.
 * Serializes checkout ownership across verification and tag publication, preserves pending
 * append-only release record rows when the shared checkout is already verified at `commit`, never
 * moves an existing tag, and converts unconfirmed pushes to `{ kind: "unknown" }`.
 */
export function createReleaseTagPublisherAdapter(
  options: ReleaseTagPublisherAdapterOptions,
): ReleaseActionPorts["publishTag"] {
  const importTags = options.importTags ?? [];

  return async ({
    idempotencyKey,
    commit: rawCommit,
    version: rawVersion,
  }): Promise<PublishTagResult> => {
    const commit = normalizeSha40(rawCommit);
    const version = rawVersion.trim();
    if (!commit || !version) {
      return { kind: "failed", reason: "Tag publication requires a 40-char commit and version." };
    }
    const tagName = options.tagNameFor(version);
    if (!isSafeTagName(tagName)) {
      return { kind: "failed", reason: `Invalid release tag name "${tagName}".` };
    }

    return withCheckoutTurn(options.checkout, async () => {
      const prepProblem = await ensureCheckoutReadyForTag(options, commit, importTags);
      if (prepProblem) return { kind: "failed", reason: prepProblem };

      const tagged = await options.checkout.tag(tagName);
      if ("notStarted" in tagged) {
        return { kind: "failed", reason: tagged.notStarted };
      }
      const pushed = await options.checkout.pushTags({
        names: [tagName],
        authorizePush: async (tags) => {
          if (tags.length !== 1 || tags[0]!.name !== tagName || !normalizeSha40(tags[0]!.object)) {
            return false;
          }
          return options.authorizeTagPush
            ? options.authorizeTagPush({ idempotencyKey, commit, version, tags })
            : true;
        },
      });
      if ("unknown" in pushed) {
        return { kind: "unknown", reason: pushed.unknown };
      }
      if ("refused" in pushed) {
        return { kind: "failed", reason: pushed.refused };
      }
      if ("withheld" in pushed) {
        return { kind: "failed", reason: "Release tag push was withheld by authorization." };
      }
      const publishedTags = "pushed" in pushed ? pushed.pushed : pushed.recovered;
      const matched = publishedTags.find((entry) => entry.name === tagName);
      const tagObject = normalizeSha40(matched?.object);
      if (!matched || !tagObject) {
        return {
          kind: "failed",
          reason: `Tag push response did not return a valid 40-char object for "${tagName}".`,
        };
      }
      return {
        kind: "published",
        tagName,
        tagObject,
        summary: `Published immutable tag ${tagName} (${tagObject.slice(0, 12)}).`,
      };
    });
  };
}

/**
 * Adapts `DeliveryCheckoutPort.commitRecords` to `ReleaseActionPorts["writeRecords"]`.
 * Commits only append-only configured release records with `--force-with-lease` against verified
 * remote head, converting unconfirmed pushes to `{ kind: "unknown" }`.
 */
export function createReleaseRecordsAdapter(
  options: ReleaseRecordsAdapterOptions,
): ReleaseActionPorts["writeRecords"] {
  if (options.records.length === 0) {
    throw new Error("Release records adapter requires at least one configured record path.");
  }

  return async ({
    idempotencyKey,
    runId,
    commit: rawCommit,
    version: rawVersion,
    tagName,
  }): Promise<WriteRecordsResult> => {
    const commit = normalizeSha40(rawCommit);
    const version = rawVersion.trim();
    if (!commit || !version) {
      return {
        kind: "failed",
        reason: "Release records commit requires a 40-char commit and version.",
      };
    }
    return withCheckoutTurn(options.checkout, async () => {
      const expectedHead = normalizeSha40(await options.branch.head());
      if (!expectedHead) {
        return { kind: "failed", reason: "Could not read a valid 40-char default branch head." };
      }
      const message =
        options.messageFor?.({ version, runId, tagName }) ??
        `Record release ${version}${tagName ? ` (${tagName})` : ""} [run ${runId}]`;
      const result = await options.checkout.commitRecords({
        base: commit,
        expectedHead,
        records: [...options.records],
        message,
        authorizePush: async (pushInput) =>
          options.authorizeRecordsPush
            ? options.authorizeRecordsPush({ idempotencyKey, ...pushInput })
            : true,
      });
      if (result === null) {
        return { kind: "failed", reason: "No release record rows were appended to commit." };
      }
      if ("unknown" in result) {
        return { kind: "unknown", reason: result.unknown };
      }
      if ("refused" in result) {
        return { kind: "failed", reason: result.refused };
      }
      if ("withheld" in result) {
        return { kind: "failed", reason: "Release records push was withheld by authorization." };
      }
      const record = "recovered" in result ? result.recovered : result;
      const recordsCommit = normalizeSha40(record.commit);
      if (!recordsCommit) {
        return { kind: "failed", reason: `Invalid release records commit "${record.commit}".` };
      }
      return {
        kind: "recorded",
        recordsCommit,
        summary: `Recorded release ${version} at ${recordsCommit.slice(0, 12)}.`,
      };
    });
  };
}

/** Composes all four disconnected release action adapters into one `ReleaseActionPorts`. */
export function createReleaseActionPorts(options: ReleaseActionPortsOptions): ReleaseActionPorts {
  return {
    checkMainUnmoved: createReleaseMainGuardAdapter(options.mainGuard),
    deployAndVerify: createReleaseDeployVerifyAdapter(options.deployVerify),
    publishTag: createReleaseTagPublisherAdapter(options.tagPublisher),
    writeRecords: createReleaseRecordsAdapter(options.records),
  };
}
