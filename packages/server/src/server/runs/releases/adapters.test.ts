import { describe, expect, it, vi } from "vitest";

import type {
  DeliveryCheckoutPort,
  DeliveryStepAdapter,
  DeliveryStepRequest,
} from "../../factory/lean/delivery/executor.js";
import {
  createReleaseActionPorts,
  createReleaseDeployVerifyAdapter,
  createReleaseMainGuardAdapter,
  createReleaseRecordsAdapter,
  createReleaseTagPublisherAdapter,
} from "./adapters.js";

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
});
