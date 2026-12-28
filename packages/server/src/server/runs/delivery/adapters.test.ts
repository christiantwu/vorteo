import { mkdir, mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RecoverableMergeGate } from "../../factory/lean/merge-gate.js";
import type { Acceptance, PullRef, Verdict } from "../../factory/lean/types.js";
import { createDeliveryActions } from "./actions.js";
import {
  createDeliveryActionPorts,
  createInstallationUpgradeAdapter,
  createLeanDeliveryMergeAdapter,
  type DeliveryPullFacts,
} from "./adapters.js";
import { buildVorteoDeliveryGraph, DELIVERY_STEP_NAMES } from "./graphs.js";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

const HEAD_1 = "1111111111111111111111111111111111111111";
const HEAD_2 = "2222222222222222222222222222222222222222";
const MERGE_SHA = "3333333333333333333333333333333333333333";
const UPGRADE_ID = "c4868baa-577d-400a-91e4-146f2bd04a35";
const REVISION_ID = "3052a6b8-f706-47ce-b919-f6280a003a87";

const SAMPLE_VERDICT: Verdict = {
  verdict: "approve",
  headSha: HEAD_1,
  summary: "Looks good",
  improvements: [],
};

const SAMPLE_ACCEPTANCE: Acceptance = {
  issue: 42,
  headSha: HEAD_1,
  planRevision: "plan-1",
  verdict: "accept",
  summary: "Accepted",
  improvements: [],
  recordedAt: "2026-12-28T05:00:00.000Z",
};

function makeSourceUpgradePayload(overrides: Record<string, unknown> = {}) {
  return {
    id: UPGRADE_ID,
    revision: REVISION_ID,
    kind: "source-upgrade",
    sourceCommit: MERGE_SHA,
    effectiveCommit: MERGE_SHA,
    previousCommit: HEAD_1,
    createdAt: "2026-12-28T05:34:03.608Z",
    status: "succeeded",
    detail: `Upgraded to commit ${MERGE_SHA.slice(0, 12)}.`,
    reason: "Install reviewed main commit",
    requestedBy: "Vorteo :: Builds",
    lastRelease: "release-26.12.2700-beta",
    steps: [
      { name: "snapshot", status: "succeeded", detail: "Snapshot saved." },
      { name: "fetch", status: "succeeded", detail: "Fetched commit." },
      { name: "host", status: "succeeded", detail: "Host upgraded." },
      { name: "coordinator", status: "succeeded", detail: "Coordinator upgraded." },
      { name: "dev", status: "skipped", detail: "No Dev container." },
    ],
    ...overrides,
  };
}

function requestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function makeUpdateStatusPayload(overrides: Record<string, unknown> = {}) {
  return {
    policy: { mode: "manual", channel: "beta" },
    check: {
      checkedAt: null,
      error: null,
      installedVersion: "26.12.2700",
      latest: null,
    },
    active: null,
    current: {
      sourceCommit: MERGE_SHA,
      reviewedCommit: MERGE_SHA,
      release: null,
      aheadOf: "release-26.12.2700-beta",
      version: "26.12.2700",
    },
    coordinatorFollow: {
      available: false,
      detail: "The coordinator already runs the Host release.",
      current: {
        coordinatorRelease: `/releases/${MERGE_SHA}`,
        runningRelease: `/releases/${MERGE_SHA}`,
        hostRelease: `/releases/${MERGE_SHA}`,
      },
      job: null,
    },
    ...overrides,
  };
}

describe("Milestone 7 Slice 7B delivery action adapters", () => {
  it("merges strictly through Lean's RecoverableMergeGate and handles moved head, already-merged recovery, and refusals", async () => {
    const mergedHooks: Array<{ pr: number; issue: number; mergeCommit: string }> = [];
    let currentPull: DeliveryPullFacts = {
      number: 1245,
      state: "OPEN",
      headSha: HEAD_1,
      checks: "pass",
      mergeable: true,
    };
    const prRef: PullRef = { number: 1245, headSha: HEAD_1, checks: "pass" };

    const evaluate = vi.fn<RecoverableMergeGate["evaluate"]>(async () => ({
      ready: true,
      pr: prRef,
      verdict: SAMPLE_VERDICT,
      acceptance: SAMPLE_ACCEPTANCE,
    }));
    const merge = vi.fn<RecoverableMergeGate["merge"]>(async () => ({ mergeSha: MERGE_SHA }));
    const recoverMerged = vi.fn<RecoverableMergeGate["recoverMerged"]>(async () => ({
      mergeSha: MERGE_SHA,
    }));

    const adapter = createLeanDeliveryMergeAdapter({
      issueForPr: async (pr) => (pr === 1245 ? 42 : null),
      readPull: async () => currentPull,
      mergeGate: { evaluate, merge, recoverMerged },
      onMerged: async (info) => {
        mergedHooks.push({ pr: info.pr, issue: info.issue, mergeCommit: info.mergeCommit });
      },
    });

    const controller = new AbortController();

    // Happy path: evaluates and merges through Lean's gate.
    const ok = await adapter({
      idempotencyKey: "k1",
      runId: "r1",
      pr: 1245,
      expectedHead: HEAD_1,
      signal: controller.signal,
    });
    expect(ok).toMatchObject({ kind: "merged", mergeCommit: MERGE_SHA });
    expect(evaluate).toHaveBeenCalledWith(42);
    expect(merge).toHaveBeenCalledTimes(1);
    expect(mergedHooks).toEqual([{ pr: 1245, issue: 42, mergeCommit: MERGE_SHA }]);

    // Moved head: reports out-of-date without invoking merge gate.
    currentPull = { ...currentPull, headSha: HEAD_2 };
    const stale = await adapter({
      idempotencyKey: "k2",
      runId: "r1",
      pr: 1245,
      expectedHead: HEAD_1,
      signal: controller.signal,
    });
    expect(stale.kind).toBe("out-of-date");
    expect(merge).toHaveBeenCalledTimes(1);

    // Already merged on GitHub for the exact expected head: confirms via recoverMerged.
    currentPull = {
      number: 1245,
      state: "MERGED",
      headSha: HEAD_1,
      checks: "pass",
      mergeable: null,
    };
    const recovered = await adapter({
      idempotencyKey: "k3",
      runId: "r1",
      pr: 1245,
      expectedHead: HEAD_1,
      signal: controller.signal,
    });
    expect(recovered).toMatchObject({ kind: "merged", mergeCommit: MERGE_SHA });
    expect(recoverMerged).toHaveBeenCalledWith(42, {
      number: 1245,
      headSha: HEAD_1,
      checks: "pass",
    });

    // Already merged for a different head: fails closed as refused without recoverMerged.
    currentPull = {
      number: 1245,
      state: "MERGED",
      headSha: HEAD_2,
      checks: "pass",
      mergeable: null,
    };
    const wrongMerged = await adapter({
      idempotencyKey: "k4",
      runId: "r1",
      pr: 1245,
      expectedHead: HEAD_1,
      signal: controller.signal,
    });
    expect(wrongMerged.kind).toBe("refused");
    expect(recoverMerged).toHaveBeenCalledTimes(1);

    // Gate approves a mismatched PR number: refused without calling merge().
    currentPull = { number: 1245, state: "OPEN", headSha: HEAD_1, checks: "pass", mergeable: true };
    evaluate.mockResolvedValueOnce({
      ready: true,
      pr: { number: 9999, headSha: HEAD_1, checks: "pass" },
      verdict: SAMPLE_VERDICT,
      acceptance: SAMPLE_ACCEPTANCE,
    });
    const wrongPr = await adapter({
      idempotencyKey: "k5",
      runId: "r1",
      pr: 1245,
      expectedHead: HEAD_1,
      signal: controller.signal,
    });
    expect(wrongPr.kind).toBe("refused");
    expect(merge).toHaveBeenCalledTimes(1);

    // Unlinked PR refuses cleanly.
    const unlinked = await adapter({
      idempotencyKey: "k6",
      runId: "r1",
      pr: 7777,
      expectedHead: HEAD_1,
      signal: controller.signal,
    });
    expect(unlinked.kind).toBe("refused");
  });

  it("enforces HTTPS/loopback client validation, never calls owner approval routes, and replays submitted install receipts without double-POSTing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vorteo-delivery-install-adapter-"));
    tempDirs.push(dir);
    const receiptDir = join(dir, "receipts");

    // Non-HTTPS remote origin and URL credentials are rejected.
    expect(() =>
      createInstallationUpgradeAdapter({
        client: { origin: "http://example.com:8787", token: "secret-tok", kind: "host-agent" },
        receiptDir,
        trustedRoot: dir,
      }),
    ).toThrow(/https/i);
    expect(() =>
      createInstallationUpgradeAdapter({
        client: {
          origin: "https://user:pass@example.com",
          token: "secret-tok",
          kind: "host-agent",
        },
        receiptDir,
        trustedRoot: dir,
      }),
    ).toThrow(/credentials/i);

    const calls: Array<{ url: string; method: string; redirect: RequestRedirect | undefined }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = requestUrl(input);
      calls.push({ url, method: init?.method ?? "GET", redirect: init?.redirect });
      if (url.endsWith("/api/installation/source-upgrades") && init?.method === "POST") {
        return new Response(JSON.stringify(makeSourceUpgradePayload({ status: "pending" })), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith(`/api/installation/source-upgrades/${UPGRADE_ID}`)) {
        return new Response(JSON.stringify(makeSourceUpgradePayload({ status: "succeeded" })), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/installation/update-status")) {
        return new Response(JSON.stringify(makeUpdateStatusPayload()), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    };

    const adapter = createInstallationUpgradeAdapter({
      client: { origin: "http://127.0.0.1:4789", token: "scoped-host-token", kind: "host-agent" },
      receiptDir,
      trustedRoot: dir,
      requester: "Vorteo :: Builds",
      fetchImpl,
    });
    const controller = new AbortController();

    // First submit POSTs once and writes submitted receipt.
    const first = await adapter.submitInstallRequest({
      idempotencyKey: "run-1:1:1",
      runId: "run-1",
      commit: MERGE_SHA,
      signal: controller.signal,
    });
    expect(first).toEqual({ requestId: UPGRADE_ID });

    // Second submit (e.g. after daemon restart) replays durable receipt without a second POST.
    const second = await adapter.submitInstallRequest({
      idempotencyKey: "run-1:1:1",
      runId: "run-1",
      commit: MERGE_SHA,
      signal: controller.signal,
    });
    expect(second).toEqual({ requestId: UPGRADE_ID });
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
    expect(calls.every((c) => c.redirect === "error")).toBe(true);
    expect(calls.every((c) => !c.url.includes("/owner/") && !c.url.includes("/decision"))).toBe(
      true,
    );

    // Inspect verifies succeeded steps + update-status commit & coordinator alignment.
    const inspected = await adapter.inspectInstallRequest({
      requestId: UPGRADE_ID,
      signal: controller.signal,
    });
    expect(inspected).toEqual({
      kind: "installed",
      installedCommit: MERGE_SHA,
      servedInterface: "26.12.2700",
      summary: `Upgraded to commit ${MERGE_SHA.slice(0, 12)}.`,
    });

    // Zero leftover temp files in receiptDir.
    const files = await readdir(receiptDir);
    expect(files.every((f) => !f.endsWith(".tmp"))).toBe(true);
  });

  it("fences mid-POST crashes atomically via temp+link, rejects symlinked receipt dirs, and fails closed on coordinator mismatch or partial steps", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vorteo-delivery-install-race-"));
    tempDirs.push(dir);
    const receiptDir = join(dir, "receipts");

    // 1) Atomic submitting fence: if a POST throws mid-flight (network drop), a retry NEVER double-POSTs.
    let postCount = 0;
    const crashingAdapter = createInstallationUpgradeAdapter({
      client: { origin: "https://vorteo.example.test", token: "scoped-token", kind: "host-agent" },
      receiptDir,
      trustedRoot: dir,
      fetchImpl: async () => {
        postCount += 1;
        throw new Error("socket hang up");
      },
    });
    const controller = new AbortController();
    await expect(
      crashingAdapter.submitInstallRequest({
        idempotencyKey: "run-crash:1:1",
        runId: "run-crash",
        commit: MERGE_SHA,
        signal: controller.signal,
      }),
    ).rejects.toThrow(/socket hang up/i);
    await expect(
      crashingAdapter.submitInstallRequest({
        idempotencyKey: "run-crash:1:1",
        runId: "run-crash",
        commit: MERGE_SHA,
        signal: controller.signal,
      }),
    ).rejects.toThrow(/already in flight or interrupted/i);
    expect(postCount).toBe(1);

    // 2) Concurrent submitters racing before atomic link: only one POST runs; loser fails closed without double-POSTing.
    let pausedBeforeLink!: () => void;
    const pausedBeforeLinkDone = new Promise<void>((resolve) => {
      pausedBeforeLink = resolve;
    });
    let releaseLink!: () => void;
    const releaseLinkGate = new Promise<void>((resolve) => {
      releaseLink = resolve;
    });
    let racePosts = 0;
    const raceFetch: typeof fetch = async () => {
      racePosts += 1;
      return new Response(JSON.stringify(makeSourceUpgradePayload({ status: "pending" })), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };
    const raceDir = join(dir, "race-receipts");
    const adapterA = createInstallationUpgradeAdapter({
      client: { origin: "https://vorteo.example.test", token: "scoped-token", kind: "host-agent" },
      receiptDir: raceDir,
      trustedRoot: dir,
      fetchImpl: raceFetch,
      beforeReceiptLink: async () => {
        pausedBeforeLink();
        await releaseLinkGate;
      },
    });
    const adapterB = createInstallationUpgradeAdapter({
      client: { origin: "https://vorteo.example.test", token: "scoped-token", kind: "host-agent" },
      receiptDir: raceDir,
      trustedRoot: dir,
      fetchImpl: raceFetch,
    });
    const claimA = adapterA.submitInstallRequest({
      idempotencyKey: "run-race:1:1",
      runId: "run-race",
      commit: MERGE_SHA,
      signal: controller.signal,
    });
    await pausedBeforeLinkDone;
    const resultB = await adapterB.submitInstallRequest({
      idempotencyKey: "run-race:1:1",
      runId: "run-race",
      commit: MERGE_SHA,
      signal: controller.signal,
    });
    expect(resultB).toEqual({ requestId: UPGRADE_ID });
    releaseLink();
    // Adapter A hits EEXIST and replays Adapter B's submitted receipt without a second POST!
    const resultA = await claimA;
    expect(resultA).toEqual({ requestId: UPGRADE_ID });
    expect(racePosts).toBe(1);

    // 3) Symlinked receiptDir is rejected fail-closed.
    const symlinkDir = join(dir, "sym-receipts");
    await symlink(raceDir, symlinkDir);
    const symAdapter = createInstallationUpgradeAdapter({
      client: { origin: "https://vorteo.example.test", token: "scoped-token", kind: "host-agent" },
      receiptDir: symlinkDir,
      trustedRoot: dir,
      fetchImpl: raceFetch,
    });
    await expect(
      symAdapter.submitInstallRequest({
        idempotencyKey: "run-sym:1:1",
        runId: "run-sym",
        commit: MERGE_SHA,
        signal: controller.signal,
      }),
    ).rejects.toThrow(/symlinked/i);

    // 4) Coordinator status edge cases: rejected, cancelled->superseded, failed coordinator step, lagging coordinatorFollow, invalid UUID.
    const makeInspector = (
      upgradePayload: Record<string, unknown>,
      updatePayload: Record<string, unknown> = makeUpdateStatusPayload(),
    ) =>
      createInstallationUpgradeAdapter({
        client: {
          origin: "https://vorteo.example.test",
          token: "scoped-token",
          kind: "host-agent",
        },
        receiptDir,
        trustedRoot: dir,
        fetchImpl: async (input) => {
          const url = requestUrl(input);
          if (url.includes("/update-status")) {
            return new Response(JSON.stringify(updatePayload), { status: 200 });
          }
          return new Response(JSON.stringify(upgradePayload), { status: 200 });
        },
      });

    expect(
      await makeInspector(
        makeSourceUpgradePayload({ status: "rejected", detail: "Owner said no" }),
      ).inspectInstallRequest({
        requestId: UPGRADE_ID,
        signal: controller.signal,
      }),
    ).toEqual({ kind: "rejected", reason: "Owner said no" });

    expect(
      await makeInspector(
        makeSourceUpgradePayload({ status: "cancelled", detail: "Superseded" }),
      ).inspectInstallRequest({
        requestId: UPGRADE_ID,
        signal: controller.signal,
      }),
    ).toEqual({ kind: "superseded", reason: "Superseded" });

    expect(
      await makeInspector(
        makeSourceUpgradePayload({
          status: "succeeded",
          steps: [
            { name: "host", status: "succeeded", detail: "ok" },
            { name: "coordinator", status: "rolled-back", detail: "rolled back" },
          ],
        }),
      ).inspectInstallRequest({ requestId: UPGRADE_ID, signal: controller.signal }),
    ).toMatchObject({ kind: "failed" });

    expect(
      await makeInspector(
        makeSourceUpgradePayload({ status: "succeeded" }),
        makeUpdateStatusPayload({
          coordinatorFollow: { available: true, detail: "Needs follow", job: null },
        }),
      ).inspectInstallRequest({ requestId: UPGRADE_ID, signal: controller.signal }),
    ).toMatchObject({ kind: "failed" });

    expect(
      await makeInspector(makeSourceUpgradePayload()).inspectInstallRequest({
        requestId: "../etc/passwd",
        signal: controller.signal,
      }),
    ).toMatchObject({ kind: "failed" });
  });

  it("composes both adapters cleanly via createDeliveryActionPorts", () => {
    const ports = createDeliveryActionPorts({
      merge: {
        issueForPr: async () => 1,
        readPull: async () => null,
        mergeGate: {
          evaluate: async () => ({ ready: false, waitingOn: "no" }),
          merge: async () => ({ refused: "no" }),
          recoverMerged: async () => ({ refused: "no" }),
        },
      },
      install: {
        client: { origin: "http://127.0.0.1:4789", token: "tok", kind: "host-agent" },
        receiptDir: "/tmp/unused/receipts",
        trustedRoot: "/tmp/unused",
      },
    });
    expect(typeof ports.mergeThroughGate).toBe("function");
    expect(typeof ports.submitInstallRequest).toBe("function");
    expect(typeof ports.inspectInstallRequest).toBe("function");
  });

  it("enforces positive coordinator alignment, unique required steps, credential sanitization, pre-POST directory fsync, backslash ancestors, and strict UUID validation", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vorteo-delivery-r2-"));
    tempDirs.push(dir);
    const receiptDir = join(dir, "nested", "receipts");
    const controller = new AbortController();

    // 1) Invalid bearer header syntax is rejected at construction.
    expect(() =>
      createInstallationUpgradeAdapter({
        client: {
          origin: "https://vorteo.example.test",
          token: "bad token\r\nX-Injected: 1",
          kind: "host-agent",
        },
        receiptDir,
        trustedRoot: dir,
      }),
    ).toThrow(/printable/i);

    // 2) Pre-POST directory fsync ordering: created ancestor and receiptDir both sync before POST.
    const events: string[] = [];
    const syncAdapter = createInstallationUpgradeAdapter({
      client: {
        origin: "https://vorteo.example.test",
        token: "tok-sync-check",
        kind: "host-agent",
      },
      receiptDir,
      trustedRoot: dir,
      syncDir: async (target) => {
        events.push(`sync:${target}`);
      },
      fetchImpl: async () => {
        events.push("post");
        return new Response(JSON.stringify(makeSourceUpgradePayload({ status: "pending" })), {
          status: 200,
        });
      },
    });
    await syncAdapter.submitInstallRequest({
      idempotencyKey: "sync-order:1",
      runId: "r-sync",
      commit: MERGE_SHA,
      signal: controller.signal,
    });
    const postIndex = events.indexOf("post");
    expect(postIndex).toBeGreaterThan(0);
    expect(events.slice(0, postIndex)).toContain(`sync:${receiptDir}`);
    expect(events.slice(0, postIndex)).toContain(`sync:${dir}`);

    // 3) POSIX literal-backslash directory name containing an ancestor symlink is rejected.
    if (process.platform !== "win32") {
      const outside = join(dir, "outside");
      await mkdir(outside, { recursive: true });
      const backslashLink = join(dir, "bad\\ancestor");
      await symlink(outside, backslashLink);
      const backslashAdapter = createInstallationUpgradeAdapter({
        client: { origin: "https://vorteo.example.test", token: "tok-bs", kind: "host-agent" },
        receiptDir: join(backslashLink, "leaf"),
        trustedRoot: dir,
        fetchImpl: async () =>
          new Response(JSON.stringify(makeSourceUpgradePayload()), { status: 200 }),
      });
      await expect(
        backslashAdapter.submitInstallRequest({
          idempotencyKey: "bs:1",
          runId: "r-bs",
          commit: MERGE_SHA,
          signal: controller.signal,
        }),
      ).rejects.toThrow(/symlinked/i);
    }

    // 4) Credential redaction: echoed bearer tokens in coordinator errors and fetch exceptions never leak.
    const syntheticToken = "synthetic-host-cred-001";
    const leakyErrorAdapter = createInstallationUpgradeAdapter({
      client: { origin: "https://vorteo.example.test", token: syntheticToken, kind: "host-agent" },
      receiptDir: join(dir, "err-receipts"),
      trustedRoot: dir,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            error: `Unauthorized header Authorization: Bearer ${syntheticToken} rejected`,
          }),
          { status: 401 },
        ),
    });
    const echoedInspect = await leakyErrorAdapter.inspectInstallRequest({
      requestId: UPGRADE_ID,
      signal: controller.signal,
    });
    expect(echoedInspect.kind).toBe("failed");
    if (echoedInspect.kind === "failed") {
      expect(echoedInspect.reason).not.toContain(syntheticToken);
      expect(echoedInspect.reason).toContain("[redacted]");
    }

    const throwingAdapter = createInstallationUpgradeAdapter({
      client: { origin: "https://vorteo.example.test", token: syntheticToken, kind: "host-agent" },
      receiptDir: join(dir, "throw-receipts"),
      trustedRoot: dir,
      fetchImpl: async () => {
        throw new Error(`fetch failed with Bearer ${syntheticToken}`);
      },
    });
    const thrownInspect = await throwingAdapter.inspectInstallRequest({
      requestId: UPGRADE_ID,
      signal: controller.signal,
    });
    expect(thrownInspect.kind).toBe("failed");
    if (thrownInspect.kind === "failed") {
      expect(thrownInspect.reason).not.toContain(syntheticToken);
    }
    let postError: unknown = null;
    try {
      await throwingAdapter.submitInstallRequest({
        idempotencyKey: "leak-post:1",
        runId: "r-leak",
        commit: MERGE_SHA,
        signal: controller.signal,
      });
    } catch (error) {
      postError = error;
    }
    expect(postError).toBeInstanceOf(Error);
    const postErrorMessage = postError instanceof Error ? postError.message : String(postError);
    expect(postErrorMessage).not.toContain(syntheticToken);
    expect(postErrorMessage).toContain("[redacted]");

    // 5) Strict RFC-4122 UUID check refuses non-RFC UUID-shaped IDs before issuing any GET.
    let getCalls = 0;
    const strictUuidAdapter = createInstallationUpgradeAdapter({
      client: { origin: "https://vorteo.example.test", token: "tok-uuid", kind: "host-agent" },
      receiptDir,
      trustedRoot: dir,
      fetchImpl: async () => {
        getCalls += 1;
        return new Response(JSON.stringify(makeSourceUpgradePayload()), { status: 200 });
      },
    });
    const badUuidResult = await strictUuidAdapter.inspectInstallRequest({
      requestId: "11111111-1111-9111-f111-111111111111",
      signal: controller.signal,
    });
    expect(badUuidResult.kind).toBe("failed");
    expect(getCalls).toBe(0);

    // 6) Positive coordinator alignment & unique required steps, including when verifyServedInterface is provided.
    const makeCheckedInspector = (
      upgradePayload: Record<string, unknown>,
      updatePayload: Record<string, unknown>,
      verifyServedInterface?: () => Promise<string | null>,
    ) =>
      createInstallationUpgradeAdapter({
        client: { origin: "https://vorteo.example.test", token: "tok-align", kind: "host-agent" },
        receiptDir,
        trustedRoot: dir,
        verifyServedInterface,
        fetchImpl: async (input) => {
          const url = requestUrl(input);
          if (url.includes("/update-status")) {
            return new Response(JSON.stringify(updatePayload), { status: 200 });
          }
          return new Response(JSON.stringify(upgradePayload), { status: 200 });
        },
      });

    // Missing coordinatorFollow.current rejected even when available=false and custom verifier returns ok.
    expect(
      await makeCheckedInspector(
        makeSourceUpgradePayload(),
        makeUpdateStatusPayload({
          coordinatorFollow: { available: false, detail: "no current", job: null },
        }),
        async () => "26.12.2700",
      ).inspectInstallRequest({ requestId: UPGRADE_ID, signal: controller.signal }),
    ).toMatchObject({ kind: "failed" });

    // Mismatched runningRelease vs hostRelease rejected even when available=false and custom verifier returns ok.
    expect(
      await makeCheckedInspector(
        makeSourceUpgradePayload(),
        makeUpdateStatusPayload({
          coordinatorFollow: {
            available: false,
            detail: "drifted",
            current: {
              coordinatorRelease: `/releases/${HEAD_1}`,
              runningRelease: `/releases/${HEAD_1}`,
              hostRelease: `/releases/${MERGE_SHA}`,
            },
            job: null,
          },
        }),
        async () => "26.12.2700",
      ).inspectInstallRequest({ requestId: UPGRADE_ID, signal: controller.signal }),
    ).toMatchObject({ kind: "failed" });

    // Missing coordinator step rejected.
    expect(
      await makeCheckedInspector(
        makeSourceUpgradePayload({
          steps: [{ name: "host", status: "succeeded", detail: "Host ok" }],
        }),
        makeUpdateStatusPayload(),
      ).inspectInstallRequest({ requestId: UPGRADE_ID, signal: controller.signal }),
    ).toMatchObject({ kind: "failed" });

    // Contradictory duplicate coordinator steps (succeeded + rolled-back) rejected.
    expect(
      await makeCheckedInspector(
        makeSourceUpgradePayload({
          steps: [
            { name: "host", status: "succeeded", detail: "Host ok" },
            { name: "coordinator", status: "succeeded", detail: "ok" },
            { name: "coordinator", status: "rolled-back", detail: "rolled back" },
          ],
        }),
        makeUpdateStatusPayload(),
      ).inspectInstallRequest({ requestId: UPGRADE_ID, signal: controller.signal }),
    ).toMatchObject({ kind: "failed" });
  });

  it("sanitizes coordinator report text and parse errors end-to-end through createDeliveryActions and enforces ancestor fsync on concurrent and retried claims", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vorteo-delivery-r3-"));
    tempDirs.push(dir);
    const syntheticToken = "synthetic-host-cred-r3";
    const stage4Graph = buildVorteoDeliveryGraph({ stage: 4, buildsAgentId: "builds-1" });
    const installStep = stage4Graph.items.find(
      (item) => item.kind === "step" && item.name === DELIVERY_STEP_NAMES.installAction,
    );
    if (!installStep || installStep.kind !== "step") {
      throw new Error("Missing stage 4 installRequest step");
    }

    async function runInstallActionCase(
      caseName: string,
      fetchImpl: typeof fetch,
      verifyServedInterface?: () => Promise<string | null>,
    ): Promise<{ kind: "finish" | "trouble"; serialized: string }> {
      const caseReceipts = join(dir, `case-${caseName}`, "receipts");
      const installAdapter = createInstallationUpgradeAdapter({
        client: {
          origin: "https://vorteo.example.test",
          token: syntheticToken,
          kind: "host-agent",
        },
        receiptDir: caseReceipts,
        trustedRoot: dir,
        verifyServedInterface,
        fetchImpl,
      });
      let settled: { kind: "finish" | "trouble"; serialized: string } | null = null;
      let resolveSettled!: (value: { kind: "finish" | "trouble"; serialized: string }) => void;
      const done = new Promise<{ kind: "finish" | "trouble"; serialized: string }>((resolve) => {
        resolveSettled = resolve;
      });
      const actions = createDeliveryActions({
        ports: {
          mergeThroughGate: async () => ({ kind: "refused", reason: "unused" }),
          ...installAdapter,
        },
        report: {
          finish: async (...args: unknown[]) => {
            settled = { kind: "finish", serialized: JSON.stringify(args) };
            resolveSettled(settled);
            return { kind: "accepted", body: {} as never };
          },
          trouble: async (...args: unknown[]) => {
            settled = { kind: "trouble", serialized: JSON.stringify(args) };
            resolveSettled(settled);
          },
        },
        onProblem: (_runId, error) => {
          settled = { kind: "trouble", serialized: String(error) };
          resolveSettled(settled);
        },
      });
      actions.start({
        run: {
          runId: `run-${caseName}`,
          request: "test",
          directory: dir,
          startedBy: { agentId: "coord-1" },
          inner: null,
          graph: { id: stage4Graph.id, version: stage4Graph.version },
          spendingLimitTokens: null,
        },
        ticket: { place: "4", try: 1, attempt: 1 },
        step: installStep,
        given: { values: { merge_commit: MERGE_SHA }, lastResults: [] },
      });
      const outcome = await done;
      await actions.close();
      return outcome;
    }

    // 1) record.detail echoing synthetic credentials across failed, rejected, cancelled, and succeeded statuses.
    for (const status of ["failed", "rejected", "cancelled", "succeeded"] as const) {
      const result = await runInstallActionCase(`detail-${status}`, async (input, init) => {
        const url = requestUrl(input);
        if (init?.method === "POST") {
          return new Response(JSON.stringify(makeSourceUpgradePayload({ status: "pending" })), {
            status: 200,
          });
        }
        if (url.includes("/update-status")) {
          return new Response(
            JSON.stringify(
              makeUpdateStatusPayload({
                current: {
                  sourceCommit: MERGE_SHA,
                  reviewedCommit: MERGE_SHA,
                  release: null,
                  aheadOf: "release-26.12.2700-beta",
                  version: `26.12.2700-${syntheticToken}`,
                },
              }),
            ),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify(
            makeSourceUpgradePayload({
              status,
              detail: `Coordinator ${status} with Authorization: Bearer ${syntheticToken} (${syntheticToken})`,
            }),
          ),
          { status: 200 },
        );
      });
      expect(result.serialized).not.toContain(syntheticToken);
      expect(result.serialized).toContain("[redacted]");
    }

    // 2) Release-alignment mismatch diagnostics echoing synthetic credentials.
    const alignLeak = await runInstallActionCase("align-leak", async (input, init) => {
      const url = requestUrl(input);
      if (init?.method === "POST") {
        return new Response(JSON.stringify(makeSourceUpgradePayload({ status: "pending" })), {
          status: 200,
        });
      }
      if (url.includes("/update-status")) {
        return new Response(
          JSON.stringify(
            makeUpdateStatusPayload({
              coordinatorFollow: {
                available: false,
                detail: "mismatch",
                current: {
                  coordinatorRelease: `/releases/${syntheticToken}`,
                  runningRelease: `/releases/${HEAD_1}`,
                  hostRelease: `/releases/Bearer ${syntheticToken}`,
                },
                job: null,
              },
            }),
          ),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify(makeSourceUpgradePayload({ status: "succeeded" })), {
        status: 200,
      });
    });
    expect(alignLeak.kind).toBe("trouble");
    expect(alignLeak.serialized).not.toContain(syntheticToken);

    // 3) Malformed JSON and response-body read exceptions on GET and POST never leak credentials.
    const badJsonGet = await runInstallActionCase("bad-json-get", async (_input, init) => {
      if (init?.method === "POST") {
        return new Response(JSON.stringify(makeSourceUpgradePayload({ status: "pending" })), {
          status: 200,
        });
      }
      return new Response(`${syntheticToken} Bearer ${syntheticToken} not-valid-json`, {
        status: 200,
      });
    });
    expect(badJsonGet.kind).toBe("trouble");
    expect(badJsonGet.serialized).not.toContain(syntheticToken);

    const streamErrGet = await runInstallActionCase("stream-err-get", async (_input, init) => {
      if (init?.method === "POST") {
        return new Response(JSON.stringify(makeSourceUpgradePayload({ status: "pending" })), {
          status: 200,
        });
      }
      const fakeResponse = new Response("", { status: 200 });
      vi.spyOn(fakeResponse, "text").mockRejectedValue(
        new Error(`stream aborted for Bearer ${syntheticToken}`),
      );
      return fakeResponse;
    });
    expect(streamErrGet.kind).toBe("trouble");
    expect(streamErrGet.serialized).not.toContain(syntheticToken);

    // 3b) Custom verifyServedInterface throwing a bearer-bearing transport error is caught and sanitized.
    const verifierErr = await runInstallActionCase(
      "verifier-throw",
      async (input, init) => {
        const url = requestUrl(input);
        if (init?.method === "POST") {
          return new Response(JSON.stringify(makeSourceUpgradePayload({ status: "pending" })), {
            status: 200,
          });
        }
        if (url.includes("/update-status")) {
          return new Response(JSON.stringify(makeUpdateStatusPayload()), { status: 200 });
        }
        return new Response(JSON.stringify(makeSourceUpgradePayload({ status: "succeeded" })), {
          status: 200,
        });
      },
      async () => {
        throw new Error(`custom verifier failed with Authorization: Bearer ${syntheticToken}`);
      },
    );
    expect(verifierErr.kind).toBe("trouble");
    expect(verifierErr.serialized).not.toContain(syntheticToken);
    expect(verifierErr.serialized).toContain("[redacted]");

    // 4) POST transport exception drops credential-bearing cause and sanitizes message.
    const controller = new AbortController();
    const postErrAdapter = createInstallationUpgradeAdapter({
      client: { origin: "https://vorteo.example.test", token: syntheticToken, kind: "host-agent" },
      receiptDir: join(dir, "post-err", "receipts"),
      trustedRoot: dir,
      fetchImpl: async () => {
        throw new Error(`transport failed with Bearer ${syntheticToken}`);
      },
    });
    let caughtPostErr: unknown = null;
    try {
      await postErrAdapter.submitInstallRequest({
        idempotencyKey: "post-cause:1",
        runId: "r-cause",
        commit: MERGE_SHA,
        signal: controller.signal,
      });
    } catch (error) {
      caughtPostErr = error;
    }
    expect(caughtPostErr).toBeInstanceOf(Error);
    expect((caughtPostErr as Error).message).not.toContain(syntheticToken);
    expect((caughtPostErr as Error).cause).toBeUndefined();

    // 5) Delayed parent sync concurrency: Caller A creates receiptDir and pauses in syncDir(parent);
    //    Caller B observes existing receiptDir and must still sync parent before POSTing.
    const concParent = join(dir, "concurrent-parent");
    const concLeaf = join(concParent, "leaf");
    let releaseParentA!: () => void;
    let parentACalled!: () => void;
    const parentAPaused = new Promise<void>((resolve) => {
      parentACalled = resolve;
    });
    const parentAGate = new Promise<void>((resolve) => {
      releaseParentA = resolve;
    });
    let parentSyncCalls = 0;
    const concEvents: string[] = [];
    const concAdapter = createInstallationUpgradeAdapter({
      client: { origin: "https://vorteo.example.test", token: "tok-conc", kind: "host-agent" },
      receiptDir: concLeaf,
      trustedRoot: dir,
      syncDir: async (target) => {
        if (target === concParent) {
          parentSyncCalls += 1;
          const callNum = parentSyncCalls;
          concEvents.push(`sync-parent-start:${callNum}`);
          if (callNum === 1) {
            parentACalled();
            await parentAGate;
          }
          concEvents.push(`sync-parent-done:${callNum}`);
          return;
        }
        concEvents.push(`sync:${target}`);
      },
      fetchImpl: async () => {
        concEvents.push("post");
        return new Response(JSON.stringify(makeSourceUpgradePayload({ status: "pending" })), {
          status: 200,
        });
      },
    });

    const callerA = concAdapter.submitInstallRequest({
      idempotencyKey: "conc:A",
      runId: "r-conc-a",
      commit: MERGE_SHA,
      signal: controller.signal,
    });
    await parentAPaused;

    // Caller B starts while Caller A is still paused inside syncDir(concParent).
    await concAdapter.submitInstallRequest({
      idempotencyKey: "conc:B",
      runId: "r-conc-b",
      commit: MERGE_SHA,
      signal: controller.signal,
    });
    const firstPostIdx = concEvents.indexOf("post");
    expect(firstPostIdx).toBeGreaterThan(0);
    // Caller B's own sync of concParent AND concLeaf completed before its POST.
    expect(concEvents.slice(0, firstPostIdx)).toContain("sync-parent-done:2");
    expect(concEvents.slice(0, firstPostIdx)).toContain(`sync:${concLeaf}`);

    releaseParentA();
    await callerA;

    // 6) Failed parent sync followed by retry: Attempt 1 fails after mkdir(leaf) with zero POSTs;
    //    Attempt 2 sees existing leaf and retries syncDir(parent) before POSTing.
    const retryParent = join(dir, "retry-parent");
    const retryLeaf = join(retryParent, "leaf");
    let failFirstParentSync = true;
    const retryEvents: string[] = [];
    let retryPosts = 0;
    const retryAdapter = createInstallationUpgradeAdapter({
      client: { origin: "https://vorteo.example.test", token: "tok-retry", kind: "host-agent" },
      receiptDir: retryLeaf,
      trustedRoot: dir,
      syncDir: async (target) => {
        if (target === retryParent && failFirstParentSync) {
          failFirstParentSync = false;
          retryEvents.push("sync-parent-fail");
          throw new Error("EIO syncing retry parent");
        }
        retryEvents.push(`sync:${target}`);
      },
      fetchImpl: async () => {
        retryPosts += 1;
        retryEvents.push("post");
        return new Response(JSON.stringify(makeSourceUpgradePayload({ status: "pending" })), {
          status: 200,
        });
      },
    });

    await expect(
      retryAdapter.submitInstallRequest({
        idempotencyKey: "retry-sync:1",
        runId: "r-retry-sync",
        commit: MERGE_SHA,
        signal: controller.signal,
      }),
    ).rejects.toThrow(/EIO syncing retry parent/);
    expect(retryPosts).toBe(0);
    expect(await readdir(retryLeaf)).toEqual([]);

    await retryAdapter.submitInstallRequest({
      idempotencyKey: "retry-sync:1",
      runId: "r-retry-sync",
      commit: MERGE_SHA,
      signal: controller.signal,
    });
    expect(retryPosts).toBe(1);
    const retryPostIdx = retryEvents.indexOf("post");
    expect(retryEvents.slice(0, retryPostIdx)).toContain(`sync:${retryParent}`);
    expect(retryEvents.slice(0, retryPostIdx)).toContain(`sync:${retryLeaf}`);
  });
});
