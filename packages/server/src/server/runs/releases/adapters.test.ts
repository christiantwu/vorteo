import { appendFile, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createDeliveryCheckout,
  createGitRunner,
  createVerifiedCheckout,
} from "../../factory/lean/delivery/adapters.js";
import type {
  DeliveryCheckoutPort,
  DeliveryStepAdapter,
  DeliveryStepRequest,
} from "../../factory/lean/delivery/executor.js";
import { createRunRecordStore } from "../record/store.js";
import { createReleaseActions } from "./actions.js";
import {
  createReleaseActionPorts,
  createReleaseDeployVerifyAdapter,
  createReleaseMainGuardAdapter,
  createReleaseRecordsAdapter,
  createReleaseTagPublisherAdapter,
} from "./adapters.js";
import { buildReleaseGraph, RELEASE_STEP_NAMES } from "./graphs.js";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

const COMMIT_1 = "1111111111111111111111111111111111111111";
const COMMIT_2 = "2222222222222222222222222222222222222222";
const TAG_OBJ = "3333333333333333333333333333333333333333";
const RECORDS_SHA = "4444444444444444444444444444444444444444";
const ARTIFACT_HEX = "a".repeat(64);

function makeCheckoutStub(): Pick<
  DeliveryCheckoutPort,
  "prepare" | "artifactEvidence" | "tag" | "tags" | "pushTags" | "commitRecords"
> {
  return {
    prepare: vi.fn(async ({ commit }) => ({ head: commit })),
    artifactEvidence: vi.fn(async () => ({ digest: ARTIFACT_HEX, dependencies: null })),
    tag: vi.fn(async () => ({ tagged: true as const })),
    tags: vi.fn(async () => ({})),
    pushTags: vi.fn(async ({ names, authorizePush }) => {
      const tags = names.map((name) => ({ name, object: TAG_OBJ }));
      if (!(await authorizePush(tags))) return { withheld: true as const };
      return { pushed: tags };
    }),
    commitRecords: vi.fn(async ({ expectedHead, records, authorizePush }) => {
      const allowed = await authorizePush({
        commit: RECORDS_SHA,
        parent: expectedHead,
        expectedHead,
      });
      if (!allowed) return { withheld: true as const };
      return { commit: RECORDS_SHA, parent: expectedHead, paths: [...records] };
    }),
  };
}

describe("Milestone 8 Slice 8B release action adapters", () => {
  it("checks whether main is unmoved, detects moved main, and respects cancellation", async () => {
    let head = COMMIT_1;
    const guard = createReleaseMainGuardAdapter({
      branch: { head: async () => head },
    });
    const controller = new AbortController();

    expect(
      await guard({ runId: "r1", expectedCommit: COMMIT_1, signal: controller.signal }),
    ).toMatchObject({ kind: "unmoved" });

    head = COMMIT_2;
    expect(
      await guard({ runId: "r1", expectedCommit: COMMIT_1, signal: controller.signal }),
    ).toMatchObject({ kind: "moved" });

    controller.abort();
    expect(
      await guard({ runId: "r1", expectedCommit: COMMIT_2, signal: controller.signal }),
    ).toMatchObject({ kind: "failed" });
  });

  it("runs deploy then verify via VORTEO_RELEASE_* env vars, refuses legacy placeholders, reads artifactEvidence, and maps timeout to unknown", async () => {
    const checkout = makeCheckoutStub();
    const seenRequests: DeliveryStepRequest[] = [];
    const stepAdapter: DeliveryStepAdapter = {
      run: vi.fn(async (req) => {
        seenRequests.push(req);
        if (req.command === "scripts/deploy.sh") {
          return { exitCode: 0, stdout: "deployed ok\n" };
        }
        return {
          exitCode: 0,
          stdout: `checking...\n${JSON.stringify({ version: "26.12.2701-beta", commit: COMMIT_1, artifact: "beta-2701" })}\n`,
        };
      }),
    };

    // Legacy placeholder interpolation is refused at construction time.
    expect(() =>
      createReleaseDeployVerifyAdapter({
        checkout,
        stepAdapter,
        records: ["RELEASES.csv"],
        deployCommand: "scripts/deploy.sh {version}",
        verifyCommand: "scripts/verify.sh",
        timeoutMs: 60_000,
        outputPathFor: ({ phase }) => `/tmp/${phase}.log`,
      }),
    ).toThrow(/placeholder/i);

    const adapter = createReleaseDeployVerifyAdapter({
      checkout,
      stepAdapter,
      records: ["RELEASES.csv"],
      deployCommand: "scripts/deploy.sh",
      verifyCommand: "scripts/verify.sh",
      timeoutMs: 60_000,
      outputPathFor: ({ idempotencyKey, phase }) => `/tmp/${idempotencyKey}-${phase}.log`,
      artifactRequestFor: ({ verifyArtifact }) =>
        verifyArtifact
          ? { link: "releases", artifact: verifyArtifact, exclude: [], dependencies: null }
          : null,
    });

    const controller = new AbortController();
    const ok = await adapter({
      idempotencyKey: "k1",
      runId: "r1",
      commit: COMMIT_1,
      version: "26.12.2701-beta",
      signal: controller.signal,
    });
    expect(ok).toMatchObject({
      kind: "verified",
      artifactDigest: `sha256:${ARTIFACT_HEX}`,
    });
    expect(seenRequests).toHaveLength(2);
    expect(seenRequests[0]!.env).toEqual({
      VORTEO_RELEASE_COMMIT: COMMIT_1,
      VORTEO_RELEASE_VERSION: "26.12.2701-beta",
    });

    // Deploy timeout / signal -> unknown (never retried automatically).
    const timeoutAdapter = createReleaseDeployVerifyAdapter({
      checkout,
      stepAdapter: { run: async () => null },
      records: ["RELEASES.csv"],
      deployCommand: "scripts/deploy.sh",
      verifyCommand: "scripts/verify.sh",
      timeoutMs: 60_000,
      outputPathFor: ({ phase }) => `/tmp/${phase}.log`,
    });
    expect(
      await timeoutAdapter({
        idempotencyKey: "k2",
        runId: "r1",
        commit: COMMIT_1,
        version: "26.12.2701-beta",
        signal: controller.signal,
      }),
    ).toMatchObject({ kind: "unknown" });

    // Verify report version mismatch fails closed.
    const mismatchAdapter = createReleaseDeployVerifyAdapter({
      checkout,
      stepAdapter: {
        run: async (req) => ({
          exitCode: 0,
          stdout:
            req.command === "scripts/deploy.sh"
              ? "ok\n"
              : `${JSON.stringify({ version: "26.12.9999", commit: COMMIT_1, artifact: "x" })}\n`,
        }),
      },
      records: ["RELEASES.csv"],
      deployCommand: "scripts/deploy.sh",
      verifyCommand: "scripts/verify.sh",
      timeoutMs: 60_000,
      outputPathFor: ({ phase }) => `/tmp/${phase}.log`,
    });
    expect(
      await mismatchAdapter({
        idempotencyKey: "k3",
        runId: "r1",
        commit: COMMIT_1,
        version: "26.12.2701-beta",
        signal: controller.signal,
      }),
    ).toMatchObject({ kind: "failed" });
  });

  it("publishes immutable tags atomically, rejects bad tag names/conflicts, and maps unconfirmed tag/records pushes to unknown", async () => {
    const checkout = makeCheckoutStub();
    const controller = new AbortController();

    const tagger = createReleaseTagPublisherAdapter({
      checkout,
      records: ["RELEASES.csv"],
      tagNameFor: (version) => `release-${version}`,
    });
    const published = await tagger({
      idempotencyKey: "t1",
      runId: "r1",
      commit: COMMIT_1,
      version: "26.12.2701-beta",
      artifactDigest: `sha256:${ARTIFACT_HEX}`,
      signal: controller.signal,
    });
    expect(published).toMatchObject({
      kind: "published",
      tagName: "release-26.12.2701-beta",
      tagObject: TAG_OBJ,
    });

    // Unsafe tag name refused before touching checkout.
    const badTagger = createReleaseTagPublisherAdapter({
      checkout,
      records: ["RELEASES.csv"],
      tagNameFor: () => "release-../bad",
    });
    expect(
      await badTagger({
        idempotencyKey: "t2",
        runId: "r1",
        commit: COMMIT_1,
        version: "26.12.2701-beta",
        artifactDigest: null,
        signal: controller.signal,
      }),
    ).toMatchObject({ kind: "failed" });

    // Unconfirmed tag push maps to unknown.
    const unknownCheckout = makeCheckoutStub();
    unknownCheckout.pushTags = vi.fn(async () => ({ unknown: "Network lost during tag push." }));
    const unknownTagger = createReleaseTagPublisherAdapter({
      checkout: unknownCheckout,
      records: ["RELEASES.csv"],
      tagNameFor: (v) => `release-${v}`,
    });
    expect(
      await unknownTagger({
        idempotencyKey: "t3",
        runId: "r1",
        commit: COMMIT_1,
        version: "26.12.2701-beta",
        artifactDigest: null,
        signal: controller.signal,
      }),
    ).toEqual({ kind: "unknown", reason: "Network lost during tag push." });

    // Records commit happy path + unknown push + no-op refusal.
    const recorder = createReleaseRecordsAdapter({
      checkout,
      branch: { head: async () => COMMIT_1 },
      records: ["RELEASES.csv"],
    });
    expect(
      await recorder({
        idempotencyKey: "rec1",
        runId: "r1",
        commit: COMMIT_1,
        version: "26.12.2701-beta",
        tagName: "release-26.12.2701-beta",
        artifactDigest: `sha256:${ARTIFACT_HEX}`,
        signal: controller.signal,
      }),
    ).toMatchObject({ kind: "recorded", recordsCommit: RECORDS_SHA });

    const noopCheckout = makeCheckoutStub();
    noopCheckout.commitRecords = vi.fn(async () => null);
    const noopRecorder = createReleaseRecordsAdapter({
      checkout: noopCheckout,
      branch: { head: async () => COMMIT_1 },
      records: ["RELEASES.csv"],
    });
    expect(
      await noopRecorder({
        idempotencyKey: "rec2",
        runId: "r1",
        commit: COMMIT_1,
        version: "26.12.2701-beta",
        tagName: null,
        artifactDigest: null,
        signal: controller.signal,
      }),
    ).toMatchObject({ kind: "failed" });

    const unknownRecCheckout = makeCheckoutStub();
    unknownRecCheckout.commitRecords = vi.fn(async () => ({
      unknown: "Push timed out before confirmation.",
    }));
    const unknownRecorder = createReleaseRecordsAdapter({
      checkout: unknownRecCheckout,
      branch: { head: async () => COMMIT_1 },
      records: ["RELEASES.csv"],
    });
    expect(
      await unknownRecorder({
        idempotencyKey: "rec3",
        runId: "r1",
        commit: COMMIT_1,
        version: "26.12.2701-beta",
        tagName: null,
        artifactDigest: null,
        signal: controller.signal,
      }),
    ).toEqual({ kind: "unknown", reason: "Push timed out before confirmation." });
  });

  it("composes all four release adapters cleanly via createReleaseActionPorts", () => {
    const checkout = makeCheckoutStub();
    const ports = createReleaseActionPorts({
      mainGuard: { branch: { head: async () => COMMIT_1 } },
      deployVerify: {
        checkout,
        stepAdapter: { run: async () => ({ exitCode: 0, stdout: "" }) },
        records: ["RELEASES.csv"],
        deployCommand: "scripts/deploy.sh",
        verifyCommand: "scripts/verify.sh",
        timeoutMs: 60_000,
        outputPathFor: ({ phase }) => `/tmp/${phase}.log`,
      },
      tagPublisher: {
        checkout,
        records: ["RELEASES.csv"],
        tagNameFor: (v) => `release-${v}`,
      },
      records: {
        checkout,
        branch: { head: async () => COMMIT_1 },
        records: ["RELEASES.csv"],
      },
    });
    expect(typeof ports.checkMainUnmoved).toBe("function");
    expect(typeof ports.deployAndVerify).toBe("function");
    expect(typeof ports.publishTag).toBe("function");
    expect(typeof ports.writeRecords).toBe("function");
  });

  it("preserves pending append-only records on shared createDeliveryCheckout across deploy -> tag -> records, rejects artifact mismatches, bad Git ref tags, legacy placeholders, and hanging branch cancellations", async () => {
    // 1) Shared production createDeliveryCheckout across deploy -> tag -> records in sequence.
    const root = await realpath(await mkdtemp(join(tmpdir(), "vorteo-m8b-shared-")));
    tempDirs.push(root);
    const originBare = join(root, "origin.git");
    const seedDir = join(root, "seed");
    const poolDir = join(root, "pool.git");
    const checkoutDir = join(root, "checkout");
    execFileSync("git", ["init", "--bare", "--initial-branch=main", originBare]);
    execFileSync("git", ["clone", originBare, seedDir]);
    execFileSync("git", ["-C", seedDir, "config", "user.name", "Test User"]);
    execFileSync("git", ["-C", seedDir, "config", "user.email", "test@example.com"]);
    await writeFile(join(seedDir, "RELEASES.csv"), "version,commit\n", "utf8");
    execFileSync("git", ["-C", seedDir, "add", "RELEASES.csv"]);
    execFileSync("git", ["-C", seedDir, "commit", "-m", "init"]);
    execFileSync("git", ["-C", seedDir, "push", "origin", "main"]);
    const baseCommit = execFileSync("git", ["-C", seedDir, "rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim();

    const gitBinary = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    const git = createGitRunner(gitBinary);
    const checkout = createDeliveryCheckout({
      pool: poolDir,
      path: checkoutDir,
      links: [],
      remoteUrl: originBare,
      git,
      authorizeGitPush: async () => "",
      defaultBranch: "main",
      identity: { name: "Test Bot", email: "bot@example.com" },
    });
    const verifiedCheckout = createVerifiedCheckout({
      gitPath: checkoutDir,
      cwd: checkoutDir,
      git,
    });

    const stepAdapter: DeliveryStepAdapter = {
      run: async (req) => {
        if (req.command === "scripts/deploy.sh") {
          // Deploy appends a new release row into RELEASES.csv in the shared checkout.
          await appendFile(
            join(checkoutDir, "RELEASES.csv"),
            `${req.env.VORTEO_RELEASE_VERSION},${req.env.VORTEO_RELEASE_COMMIT}\n`,
            "utf8",
          );
          return { exitCode: 0, stdout: "deployed\n" };
        }
        return {
          exitCode: 0,
          stdout: `${JSON.stringify({ version: req.env.VORTEO_RELEASE_VERSION, commit: req.env.VORTEO_RELEASE_COMMIT, artifact: "sha256:verified-beta" })}\n`,
        };
      },
    };

    const sharedPorts = createReleaseActionPorts({
      mainGuard: { branch: { head: async () => baseCommit } },
      deployVerify: {
        checkout,
        stepAdapter,
        records: ["RELEASES.csv"],
        deployCommand: "scripts/deploy.sh",
        verifyCommand: "scripts/verify.sh",
        timeoutMs: 30_000,
        outputPathFor: ({ phase }) => join(root, `${phase}.log`),
      },
      tagPublisher: {
        checkout,
        verifiedCheckout,
        records: ["RELEASES.csv"],
        tagNameFor: (v) => `release-${v}`,
      },
      records: {
        checkout,
        branch: { head: async () => baseCommit },
        records: ["RELEASES.csv"],
      },
    });

    const controller = new AbortController();
    const deployed = await sharedPorts.deployAndVerify({
      idempotencyKey: "shared-deploy",
      runId: "r-shared",
      commit: baseCommit,
      version: "26.12.2702-beta",
      signal: controller.signal,
    });
    expect(deployed).toMatchObject({ kind: "verified", artifactDigest: "sha256:verified-beta" });

    const tagged = await sharedPorts.publishTag({
      idempotencyKey: "shared-tag",
      runId: "r-shared",
      commit: baseCommit,
      version: "26.12.2702-beta",
      artifactDigest: "sha256:verified-beta",
      signal: controller.signal,
    });
    expect(tagged).toMatchObject({
      kind: "published",
      tagName: "release-26.12.2702-beta",
      tagObject: baseCommit,
    });

    const recorded = await sharedPorts.writeRecords({
      idempotencyKey: "shared-rec",
      runId: "r-shared",
      commit: baseCommit,
      version: "26.12.2702-beta",
      tagName: "release-26.12.2702-beta",
      artifactDigest: "sha256:verified-beta",
      signal: controller.signal,
    });
    expect(recorded.kind).toBe("recorded");
    const remoteCsv = execFileSync("git", ["--git-dir", originBare, "show", "main:RELEASES.csv"], {
      encoding: "utf8",
    });
    expect(remoteCsv).toContain(`26.12.2702-beta,${baseCommit}`);

    // 2) Artifact identity mismatch between verify report and artifactRequestFor fails closed.
    const stubCheckout = makeCheckoutStub();
    const mismatchArtifactAdapter = createReleaseDeployVerifyAdapter({
      checkout: stubCheckout,
      stepAdapter: {
        run: async (req) => ({
          exitCode: 0,
          stdout:
            req.command === "scripts/deploy.sh"
              ? "ok\n"
              : `${JSON.stringify({ version: "26.12.2701-beta", commit: COMMIT_1, artifact: "beta-actual" })}\n`,
        }),
      },
      records: ["RELEASES.csv"],
      deployCommand: "scripts/deploy.sh",
      verifyCommand: "scripts/verify.sh",
      timeoutMs: 30_000,
      outputPathFor: ({ phase }) => join(root, `mismatch-${phase}.log`),
      artifactRequestFor: () => ({
        link: "releases",
        artifact: "beta-different",
        exclude: [],
        dependencies: null,
      }),
    });
    const mismatchRes = await mismatchArtifactAdapter({
      idempotencyKey: "art-mismatch",
      runId: "r-art",
      commit: COMMIT_1,
      version: "26.12.2701-beta",
      signal: controller.signal,
    });
    expect(mismatchRes.kind).toBe("failed");
    expect(stubCheckout.artifactEvidence).not.toHaveBeenCalled();

    // 3) Invalid Git ref component tags (rel/.beta, rel.lock/test, release.) fail before touching checkout.
    for (const badTag of ["rel/.beta", "rel.lock/test", "release."]) {
      const freshCheckout = makeCheckoutStub();
      const badTagger = createReleaseTagPublisherAdapter({
        checkout: freshCheckout,
        records: ["RELEASES.csv"],
        tagNameFor: () => badTag,
      });
      const res = await badTagger({
        idempotencyKey: `bad-${badTag}`,
        runId: "r-bad-tag",
        commit: COMMIT_1,
        version: "26.12.2701-beta",
        artifactDigest: null,
        signal: controller.signal,
      });
      expect(res.kind).toBe("failed");
      expect(freshCheckout.prepare).not.toHaveBeenCalled();
      expect(freshCheckout.tag).not.toHaveBeenCalled();
    }

    // 4) Legacy {previousVersion} and {targetVersion} placeholders refused in both deploy and verify.
    for (const placeholder of ["{previousVersion}", "{targetVersion}"]) {
      expect(() =>
        createReleaseDeployVerifyAdapter({
          checkout: stubCheckout,
          stepAdapter: { run: async () => ({ exitCode: 0, stdout: "" }) },
          records: ["RELEASES.csv"],
          deployCommand: `scripts/deploy.sh ${placeholder}`,
          verifyCommand: "scripts/verify.sh",
          timeoutMs: 30_000,
          outputPathFor: ({ phase }) => join(root, `${phase}.log`),
        }),
      ).toThrow(/placeholder/i);
      expect(() =>
        createReleaseDeployVerifyAdapter({
          checkout: stubCheckout,
          stepAdapter: { run: async () => ({ exitCode: 0, stdout: "" }) },
          records: ["RELEASES.csv"],
          deployCommand: "scripts/deploy.sh",
          verifyCommand: `scripts/verify.sh ${placeholder}`,
          timeoutMs: 30_000,
          outputPathFor: ({ phase }) => join(root, `${phase}.log`),
        }),
      ).toThrow(/placeholder/i);
    }

    // 5) Cancellation settles promptly under both stop() and close() even when branch.head() never resolves.
    const hangingPorts: ReturnType<typeof createReleaseActionPorts> = {
      checkMainUnmoved: createReleaseMainGuardAdapter({
        branch: { head: () => new Promise<string>(() => {}) },
      }),
      deployAndVerify: async () => ({ kind: "failed", reason: "unused" }),
      publishTag: async () => ({ kind: "failed", reason: "unused" }),
      writeRecords: async () => ({ kind: "failed", reason: "unused" }),
    };
    const storeHome = join(root, "runs-home");
    await mkdir(storeHome, { recursive: true });
    const store = createRunRecordStore({ home: storeHome });
    const betaGraph = buildReleaseGraph({
      kind: "beta",
      preparer: { by: "existing-thread", thread: "builds-1" },
    });
    const checkStep = betaGraph.items.find(
      (item) => item.kind === "step" && item.name === RELEASE_STEP_NAMES.checkMain,
    );
    if (!checkStep || checkStep.kind !== "step") throw new Error("missing checkMain step");
    const runStart = {
      runId: "run-cancel-guard",
      request: "cancel guard",
      directory: root,
      startedBy: { agentId: "c1" },
      inner: null,
      graph: { id: betaGraph.id, version: betaGraph.version },
      spendingLimitTokens: null,
    };
    const actionsStop = createReleaseActions({
      ports: hangingPorts,
      stepDirectory: store.stepDirectory,
      report: {
        finish: async () => ({ kind: "accepted", body: {} as never }),
        trouble: async () => {},
      },
      onProblem: () => {},
    });
    const ticket1 = { place: "2", try: 1, attempt: 1 };
    actionsStop.start({
      run: runStart,
      ticket: ticket1,
      step: checkStep,
      given: { values: { commit: COMMIT_1 }, lastResults: [] },
    });
    await Promise.race([
      actionsStop.stop({
        run: runStart,
        ticket: ticket1,
        step: checkStep,
        link: { kind: "command" },
        why: "stop",
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("stop() hung on pending branch.head()")), 2000),
      ),
    ]);
    await actionsStop.close();

    const actionsClose = createReleaseActions({
      ports: hangingPorts,
      stepDirectory: store.stepDirectory,
      report: {
        finish: async () => ({ kind: "accepted", body: {} as never }),
        trouble: async () => {},
      },
      onProblem: () => {},
    });
    const ticket2 = { place: "2", try: 1, attempt: 2 };
    actionsClose.start({
      run: { ...runStart, runId: "run-close-guard" },
      ticket: ticket2,
      step: checkStep,
      given: { values: { commit: COMMIT_1 }, lastResults: [] },
    });
    await Promise.race([
      actionsClose.close(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("close() hung on pending branch.head()")), 2000),
      ),
    ]);
  });

  it("prevents wrong-commit tag publication across deploy A -> tag B -> tag A and overlapping requests, and rejects leading-hyphen tag names", async () => {
    const controller = new AbortController();

    // 1) Leading-hyphen tag names (-beta, --force) are rejected before touching checkout.
    const hyphenCheckout = makeCheckoutStub();
    for (const badTag of ["-beta", "--force"]) {
      const tagger = createReleaseTagPublisherAdapter({
        checkout: hyphenCheckout,
        records: ["RELEASES.csv"],
        tagNameFor: () => badTag,
      });
      expect(
        await tagger({
          idempotencyKey: `hyphen:${badTag}`,
          runId: "r-hyphen",
          commit: COMMIT_1,
          version: "26.12.2701-beta",
          artifactDigest: null,
          signal: controller.signal,
        }),
      ).toMatchObject({ kind: "failed" });
    }
    expect(hyphenCheckout.prepare).not.toHaveBeenCalled();
    expect(hyphenCheckout.tag).not.toHaveBeenCalled();

    // 2) deploy A -> tag B -> tag A invalidates stale preparation state so tag A re-prepares A
    //    and tags COMMIT_1 rather than tagging COMMIT_2.
    let simulatedHead: string | null = null;
    const tagTargets = new Map<string, string>();
    const seqCheckout = {
      prepare: vi.fn(async ({ commit }: { commit: string }) => {
        simulatedHead = commit;
        return { head: commit };
      }),
      artifactEvidence: vi.fn(async () => ({
        artifact: "dist/app.tgz",
        digest: ARTIFACT_HEX,
      })),
      tag: vi.fn(async (name: string) => {
        if (!simulatedHead) return { notStarted: "no head" };
        tagTargets.set(name, simulatedHead);
        return { tagged: true as const };
      }),
      tags: vi.fn(async () => Object.fromEntries(tagTargets)),
      pushTags: vi.fn(async ({ names }: { names: readonly string[] }) => {
        const pushed: { name: string; object: string }[] = [];
        for (const name of names) {
          pushed.push({ name, object: tagTargets.get(name) ?? "" });
        }
        return { pushed };
      }),
      commitRecords: vi.fn(async () => ({
        commit: RECORDS_SHA,
        parent: COMMIT_1,
        paths: ["RELEASES.csv"],
      })),
    };

    const ports = createReleaseActionPorts({
      mainGuard: { branch: { head: async () => COMMIT_1 } },
      deployVerify: {
        checkout: seqCheckout,
        stepAdapter: {
          run: async (req) => ({
            exitCode: 0,
            stdout:
              req.command === "scripts/deploy.sh"
                ? "deployed\n"
                : `${JSON.stringify({ version: "26.12.2701-beta", commit: COMMIT_1, artifact: "dist/app.tgz" })}\n`,
          }),
        },
        records: ["RELEASES.csv"],
        deployCommand: "scripts/deploy.sh",
        verifyCommand: "scripts/verify.sh",
        timeoutMs: 30_000,
        outputPathFor: ({ phase }) => `/tmp/${phase}.log`,
      },
      tagPublisher: {
        checkout: seqCheckout,
        records: ["RELEASES.csv"],
        tagNameFor: (version) => `release-${version}`,
      },
      records: {
        checkout: seqCheckout,
        branch: { head: async () => COMMIT_1 },
        records: ["RELEASES.csv"],
      },
    });

    expect(
      await ports.deployAndVerify({
        idempotencyKey: "seq-deploy-a",
        runId: "r-a",
        commit: COMMIT_1,
        version: "26.12.2701-beta",
        signal: controller.signal,
      }),
    ).toMatchObject({ kind: "verified" });

    const tagB = await ports.publishTag({
      idempotencyKey: "seq-tag-b",
      runId: "r-b",
      commit: COMMIT_2,
      version: "26.12.2702-beta",
      artifactDigest: null,
      signal: controller.signal,
    });
    expect(tagB).toMatchObject({
      kind: "published",
      tagName: "release-26.12.2702-beta",
      tagObject: COMMIT_2,
    });

    const tagA = await ports.publishTag({
      idempotencyKey: "seq-tag-a",
      runId: "r-a",
      commit: COMMIT_1,
      version: "26.12.2701-beta",
      artifactDigest: null,
      signal: controller.signal,
    });
    expect(tagA).toMatchObject({
      kind: "published",
      tagName: "release-26.12.2701-beta",
      tagObject: COMMIT_1,
    });
    expect(tagTargets.get("release-26.12.2702-beta")).toBe(COMMIT_2);
    expect(tagTargets.get("release-26.12.2701-beta")).toBe(COMMIT_1);

    // 3) Overlapping concurrent publishTag requests with live verifiedCheckout serialize exclusively
    //    so neither call can move HEAD between verification and tag creation.
    let overlapHead = COMMIT_1;
    const overlapTags = new Map<string, string>();
    let releaseFirstVerify!: () => void;
    let firstVerifyEntered!: () => void;
    const firstVerifyReady = new Promise<void>((resolve) => {
      firstVerifyEntered = resolve;
    });
    const firstVerifyGate = new Promise<void>((resolve) => {
      releaseFirstVerify = resolve;
    });
    let atCall = 0;

    const overlapCheckout = {
      prepare: vi.fn(async ({ commit }: { commit: string }) => {
        overlapHead = commit;
        return { head: commit };
      }),
      tag: vi.fn(async (name: string) => {
        overlapTags.set(name, overlapHead);
        return { tagged: true as const };
      }),
      tags: vi.fn(async () => Object.fromEntries(overlapTags)),
      pushTags: vi.fn(async ({ names }: { names: readonly string[] }) => {
        const pushed: { name: string; object: string }[] = [];
        for (const name of names) {
          pushed.push({ name, object: overlapTags.get(name) ?? "" });
        }
        return { pushed };
      }),
    };
    const overlapVerified = {
      at: vi.fn(async ({ commit }: { commit: string }) => {
        atCall += 1;
        if (atCall === 1) {
          firstVerifyEntered();
          await firstVerifyGate;
        }
        if (overlapHead === commit) {
          return { cwd: "/tmp/overlap", head: overlapHead };
        }
        return { notStarted: `HEAD is ${overlapHead}, expected ${commit}` };
      }),
    };

    const overlapTagger = createReleaseTagPublisherAdapter({
      checkout: overlapCheckout,
      verifiedCheckout: overlapVerified,
      records: ["RELEASES.csv"],
      tagNameFor: (version) => `release-${version}`,
    });

    const p1 = overlapTagger({
      idempotencyKey: "ov-1",
      runId: "r-ov-1",
      commit: COMMIT_1,
      version: "26.12.2711-beta",
      artifactDigest: null,
      signal: controller.signal,
    });
    await firstVerifyReady;

    const p2 = overlapTagger({
      idempotencyKey: "ov-2",
      runId: "r-ov-2",
      commit: COMMIT_2,
      version: "26.12.2712-beta",
      artifactDigest: null,
      signal: controller.signal,
    });

    // Give p2 a tick to prove it waits behind p1's exclusive checkout turn instead of mutating HEAD.
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(overlapHead).toBe(COMMIT_1);
    expect(overlapCheckout.prepare).not.toHaveBeenCalled();

    releaseFirstVerify();
    const [res1, res2] = await Promise.all([p1, p2]);
    expect(res1).toMatchObject({
      kind: "published",
      tagName: "release-26.12.2711-beta",
      tagObject: COMMIT_1,
    });
    expect(res2).toMatchObject({
      kind: "published",
      tagName: "release-26.12.2712-beta",
      tagObject: COMMIT_2,
    });
    expect(overlapTags.get("release-26.12.2711-beta")).toBe(COMMIT_1);
    expect(overlapTags.get("release-26.12.2712-beta")).toBe(COMMIT_2);
  });
});
