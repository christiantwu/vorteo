import { expect, it, vi } from "vitest";
import type { FactoryReleaseEvent } from "../../../../../plugins/factory/shared/lean";
import { OwnerAccessExpired } from "@/execution-installation/client";
import {
  afterResolveError,
  DeliveryResolveRefused,
  failedDelivery,
  loadLeanReleases,
  releaseAction,
  resolveLeanDelivery,
  submitLeanRelease,
} from "./releases-model";

const production: FactoryReleaseEvent = {
  id: "live",
  kind: "promote",
  channel: "stable",
  version: "2.0",
  commit: "production-sha",
  at: "2026-11-28T12:00:00.000Z",
  artifact: "build",
  by: { runner: null, ownerAction: null },
  contents: [],
  gates: [],
};
const prior = {
  ...production,
  id: "prior",
  version: "1.0",
  at: "2026-11-27T12:00:00.000Z",
};
const beta = {
  ...production,
  id: "beta",
  version: "3.0",
  kind: "beta",
  channel: "beta",
  at: "2026-11-29T12:00:00.000Z",
};

it.each([
  {
    event: beta,
    words: "Promote 3.0 to production",
    method: "factory.lean.releases.promote",
    ids: { eventId: beta.id },
  },
  {
    event: prior,
    words: "Roll back production to 1.0",
    method: "factory.lean.releases.rollback",
    ids: { targetEventId: prior.id },
  },
])(
  "confirms the exact release through the installation cookie route for $method",
  async ({ event, words, method, ids }) => {
    const request = vi.fn(async () => ({ output: { queued: true, jobId: "job" } }));
    const action = releaseAction(event, production, production.at);
    if (!action) throw new Error("The selected release should offer an action");
    await submitLeanRelease(request, "project", action, words);
    expect(request).toHaveBeenCalledExactlyOnceWith("factory/lean", "", {
      method,
      input: {
        projectId: "project",
        expectedProduction: production.id,
        version: event.version,
        words,
        ...ids,
      },
    });
  },
);

it("offers rollback for an earlier successful beta and excludes unidentified or unfrozen builds", () => {
  expect(releaseAction(production, production)).toBeNull();
  expect(releaseAction({ ...beta, at: prior.at }, production, production.at)).toMatchObject({
    kind: "rollback",
    expectedProduction: production.id,
    event: { id: beta.id },
  });
  expect(releaseAction({ ...beta, artifact: null }, production, production.at)).toBeNull();
  expect(releaseAction(beta, production, null)).toBeNull();
});

it.each(["promote", "rollback"])("offers a newer build after production recorded a %s", (kind) => {
  const live = { ...production, kind, at: "2026-11-30T12:00:00.000Z" };
  expect(releaseAction(beta, live, production.at)).toMatchObject({
    kind: "promote",
    expectedProduction: live.id,
  });
});

it.each(["creation", "first-turn", undefined] as const)(
  "loads the exact owner Delivery recovery detail from the existing read (%s)",
  async (stage) => {
    const jobId = "promotion-in-progress";
    const commit = "d".repeat(40);
    const history = { production: null, events: [], recipe: { valid: true, error: null } };
    const invoke = vi.fn(async (method: string) => {
      if (method === "factory.lean.releases.list") return history;
      expect(method).toBe("factory.lean.view");
      return {
        production: null,
        betas: [],
        earlier: [],
        inFlight: [],
        machines: [],
        previews: [],
        recipe: history.recipe,
        health: { alerts: [], deliveryLock: null },
        delivery: {
          jobId,
          kind: "promote",
          state: "running",
          version: null,
          approvalUrl: null,
          ...(stage && { runnerRecovery: { commit, stage } }),
        },
      };
    });
    const result = await loadLeanReleases(invoke, "project");
    expect(result.deliveryRecovery).toEqual(
      stage ? { jobId, action: "promote", commit, stage } : null,
    );
    expect(invoke.mock.calls).toHaveLength(2);
  },
);

const stopped = {
  jobId: "run-7",
  kind: "promote",
  state: "failed",
  version: "3.0",
  waitingOn: null,
  approvalUrl: null,
  failureKind: "refused",
  failureReason: "Release commands never started before the runner timed out.",
};

it.each([
  { delivery: stopped, actions: ["rerun", "abandon"] },
  {
    delivery: { ...stopped, failureKind: "unknown" },
    actions: ["rerun", "verify-only", "abandon"],
  },
  // An older Host omits failure detail; its failed run is still resolvable.
  {
    delivery: { ...stopped, failureKind: undefined, failureReason: undefined },
    actions: ["rerun", "abandon"],
  },
  { delivery: { ...stopped, failureKind: "cancelled" }, actions: null },
  // An active run awaiting runner recovery is not failed, so nothing is offered.
  {
    delivery: {
      ...stopped,
      state: "running",
      failureKind: null,
      runnerRecovery: { commit: "a".repeat(40), stage: "creation" as const },
    },
    actions: null,
  },
  { delivery: null, actions: null },
  // A daemon that projects `resolve` decides exactly; these override the older-Host fallback.
  // U1: the deploy succeeded and verification then failed, so only verification and abandon apply.
  {
    delivery: {
      ...stopped,
      failureKind: "step-failed",
      resolve: { rerun: false, verifyOnly: true, abandon: true },
    },
    actions: ["verify-only", "abandon"],
  },
  // U2: a timed-out runner's closure is unknown, so the daemon keeps custody and offers nothing.
  {
    delivery: { ...stopped, resolve: { rerun: false, verifyOnly: false, abandon: false } },
    actions: [],
  },
  // The projection replaces the "unknown" proxy for Verify only.
  {
    delivery: {
      ...stopped,
      failureKind: "unknown",
      resolve: { rerun: true, verifyOnly: false, abandon: true },
    },
    actions: ["rerun", "abandon"],
  },
])("offers a stopped delivery only for a failed run: $actions", ({ delivery, actions }) => {
  const failure = failedDelivery(delivery as never);
  expect(failure?.actions ?? null).toEqual(actions);
  if (failure) expect(failure.jobId).toBe("run-7");
});

it("settles the pinned run through the owner route and returns the server's refusal", async () => {
  const request = vi.fn(async () => ({ output: { resolved: true } }));
  await resolveLeanDelivery(request, "project", "run-7", "rerun");
  expect(request).toHaveBeenCalledExactlyOnceWith("factory/lean", "", {
    method: "factory.lean.delivery.resolve",
    input: { projectId: "project", jobId: "run-7", action: "rerun" },
  });
  request.mockResolvedValueOnce({
    output: { refused: "The assigned runner's closure is unknown; abandon or wait." },
  } as never);
  const refused = await resolveLeanDelivery(request, "project", "run-7", "rerun").catch(
    (error: unknown) => error,
  );
  expect(refused).toBeInstanceOf(DeliveryResolveRefused);
  expect(afterResolveError(refused, { lock: vi.fn() })).toEqual({
    kind: "refused",
    message: "The assigned runner's closure is unknown; abandon or wait.",
  });
});

it("expires the shared owner session on an expired resolve, and hides other failures", () => {
  const expire = vi.fn();
  const lock = vi.fn(async () => {});
  expect(afterResolveError(new OwnerAccessExpired("expired"), { expire, lock })).toEqual({
    kind: "expired",
  });
  expect(expire).toHaveBeenCalledTimes(1);
  expect(lock).not.toHaveBeenCalled();
  // A source without local expiry falls back to lock().
  expect(afterResolveError(new OwnerAccessExpired("expired"), { lock })).toEqual({
    kind: "expired",
  });
  expect(lock).toHaveBeenCalledTimes(1);
  expect(afterResolveError(new Error("SENTINEL socket detail"), { lock })).toEqual({
    kind: "unavailable",
  });
});

it.each([
  {
    resolve: { rerun: false, verifyOnly: true, abandon: true },
    actions: ["verify-only", "abandon"],
  },
  { resolve: { rerun: false, verifyOnly: false, abandon: false }, actions: [] },
  { resolve: undefined, actions: ["rerun", "abandon"] },
])(
  "keeps the daemon's resolve projection through the view contract: $actions",
  async ({ resolve, actions }) => {
    const history = { production: null, events: [], recipe: { valid: true, error: null } };
    const invoke = vi.fn(async (method: string) => {
      if (method === "factory.lean.releases.list") return history;
      return {
        production: null,
        betas: [],
        earlier: [],
        inFlight: [],
        machines: [],
        previews: [],
        recipe: history.recipe,
        health: { alerts: [], deliveryLock: null },
        delivery: { ...stopped, ...(resolve && { resolve }) },
      };
    });
    const result = await loadLeanReleases(invoke, "project");
    expect(result.failedDelivery?.actions).toEqual(actions);
    expect(result.failedDelivery?.jobId).toBe("run-7");
  },
);
