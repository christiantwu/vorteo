import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { stepKey } from "../daemon/labels.js";
import { createRunDriver, type StepToStart } from "../engine/driver.js";
import { checkGraph } from "../graph/checks.js";
import { createRunPorts } from "../ports/router.js";
import { createRunRecordStore } from "../record/store.js";
import { createReleaseActions, type ReleaseActionPorts } from "./actions.js";
import {
  buildReleaseGraph,
  RELEASE_ACTIONS,
  RELEASE_PUBLISH_TAG_ACTION,
  RELEASE_STEP_NAMES,
  type ReleaseGraphKind,
} from "./graphs.js";
import { readReleaseReceipt, releaseReceiptPath, writeReleaseReceipt } from "./receipt-fence.js";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

const SHA_TARGET = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SHA_TAG = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const SHA_RECORDS = "cccccccccccccccccccccccccccccccccccccccc";
const PREPARER = { by: "existing-thread" as const, thread: "releases-coordinator" };

function hasEnded(record: { moves: readonly { move: string }[] }): boolean {
  return record.moves.some((m) => m.move === "ended");
}

function endOf(record: { moves: readonly { move: string; end?: string }[] }): string | null {
  const ended = record.moves.find((m) => m.move === "ended");
  return ended?.end ?? null;
}

async function waitFor<T>(fn: () => Promise<T> | T, predicate: (v: T) => boolean): Promise<T> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const value = await fn();
    if (predicate(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return fn();
}

function createHarness(input: {
  home: string;
  kind: ReleaseGraphKind;
  ports: ReleaseActionPorts;
  prepareValues: Record<string, string>;
  onYouStep?: (stepName: string) => string;
}) {
  const graph = buildReleaseGraph({ kind: input.kind, preparer: PREPARER });
  const store = createRunRecordStore({
    home: input.home,
    now: () => new Date("2026-12-27T18:35:00.000Z"),
  });
  let driver!: ReturnType<typeof createRunDriver>;
  const releaseActions = createReleaseActions({
    ports: input.ports,
    stepDirectory: store.stepDirectory,
    report: {
      finish: (...args) => driver.finish(...args),
      trouble: (...args) => driver.trouble(...args),
    },
    now: () => new Date("2026-12-27T18:35:00.000Z"),
    onProblem: (_runId, error) => {
      throw error instanceof Error ? error : new Error(String(error));
    },
  });
  const basePorts = createRunPorts({
    loadGraph: async () => graph,
    doers: {
      agent: {
        start: async () => ({ kind: "thread", agentId: "unused" }),
        stop: async () => {},
        check: async () => {},
      },
      check: {
        start: async () => ({ kind: "command" }),
        stop: async () => {},
        check: async () => {},
      },
      wait: {
        start: async () => ({ kind: "command" }),
        stop: async () => {},
        check: async () => {},
      },
      borrowed: {
        start: async (start: StepToStart) => {
          queueMicrotask(() => {
            void driver.finish(start.run.runId, {
              ticket: start.ticket,
              outcome: "ready",
              result: {
                values: input.prepareValues,
                summary: "",
                attachments: [],
                commit: null,
              },
            });
          });
          return { kind: "queue", agentId: PREPARER.thread };
        },
        stop: async () => {},
        check: async () => {},
      },
      you: {
        start: async (start: StepToStart) => {
          const choice = input.onYouStep?.(start.step.name);
          if (choice) {
            queueMicrotask(() => {
              void driver.finish(start.run.runId, {
                ticket: start.ticket,
                outcome: choice,
                result: { values: {}, summary: "", attachments: [], commit: null },
              });
            });
          }
          return { kind: "question", questionId: `q-${start.ticket.place}` };
        },
        stop: async () => {},
        check: async () => {},
      },
    },
    questions: {
      askYou: async () => {},
      runEnded: async () => {},
    },
  });
  const isAction = (step: StepToStart["step"] | null) =>
    step?.doer.by === "command" && step.doer.command.kind === "action";
  driver = createRunDriver({
    store,
    ports: {
      ...basePorts,
      startStep: (start) =>
        isAction(start.step)
          ? Promise.resolve(releaseActions.start(start))
          : basePorts.startStep(start),
      stopStep: (stop) =>
        isAction(stop.step) ? releaseActions.stop(stop) : basePorts.stopStep(stop),
      checkStep: (check) =>
        isAction(check.step) ? releaseActions.check(check) : basePorts.checkStep(check),
    },
    onError: (_runId, error) => {
      throw error instanceof Error ? error : new Error(String(error));
    },
  });

  const startRun = (runId: string) =>
    driver.start({
      format: 1,
      runId,
      startedAt: "2026-12-27T18:35:00.000Z",
      request: `Release ${input.kind}`,
      directory: input.home,
      fromCommit: null,
      startedBy: { agentId: "coordinator-1" },
      inner: null,
      graph: { id: graph.id, version: graph.version },
      spendingLimitTokens: null,
    });

  return { graph, store, driver, releaseActions, startRun };
}

describe("Milestone 8 Slice 8A release graphs and receipt-fenced actions", () => {
  it("builds valid save-checked Beta, Promote, and Roll back graphs that require RELEASE_ACTIONS", () => {
    for (const kind of ["beta", "promote", "rollback"] as const) {
      const graph = buildReleaseGraph({ kind, preparer: PREPARER });
      expect(
        checkGraph(graph, { lookupGraph: () => undefined, actions: new Set(RELEASE_ACTIONS) }),
      ).toEqual([]);
      // Without RELEASE_ACTIONS registered, save checks refuse the release actions.
      const withoutActions = checkGraph(graph, {
        lookupGraph: () => undefined,
        actions: new Set(),
      });
      expect(withoutActions.length).toBeGreaterThan(0);
    }
  });

  it("runs Beta and Roll back end-to-end and stops Promote on owner rejection or moved main", async () => {
    const home = await mkdtemp(join(tmpdir(), "vorteo-m8-happy-"));
    tempDirs.push(home);
    const calls: string[] = [];

    const makePorts = (mainMoved = false): ReleaseActionPorts => ({
      async checkMainUnmoved({ expectedCommit }) {
        calls.push(`check:${expectedCommit.slice(0, 6)}`);
        return mainMoved
          ? { kind: "moved", reason: "main advanced during preparation" }
          : { kind: "unmoved" };
      },
      async deployAndVerify({ version }) {
        calls.push(`deploy:${version}`);
        return { kind: "verified", artifactDigest: "sha256:artifact-ok" };
      },
      async publishTag({ version }) {
        calls.push(`tag:${version}`);
        return { kind: "published", tagName: `v${version}`, tagObject: SHA_TAG };
      },
      async writeRecords({ version, tagName }) {
        calls.push(`records:${version}:${tagName ?? "none"}`);
        return { kind: "recorded", recordsCommit: SHA_RECORDS };
      },
    });

    // 1) Beta happy path
    const beta = createHarness({
      home,
      kind: "beta",
      ports: makePorts(false),
      prepareValues: { version: "26.12.2701-beta", commit: SHA_TARGET, notes_digest: "sha256:n1" },
    });
    try {
      await beta.startRun("run-beta-1");
      const rec = await waitFor(() => beta.store.read("run-beta-1"), hasEnded);
      await beta.driver.settled("run-beta-1");
      expect(endOf(rec)).toBe("Done");
      expect(calls).toEqual([
        "check:aaaaaa",
        "deploy:26.12.2701-beta",
        "tag:26.12.2701-beta",
        "records:26.12.2701-beta:v26.12.2701-beta",
      ]);
    } finally {
      await beta.releaseActions.close();
    }

    // 2) Promote rejected by owner -> zero actions invoked
    calls.length = 0;
    const promoteRejected = createHarness({
      home,
      kind: "promote",
      ports: makePorts(false),
      prepareValues: {
        version: "26.12.2701",
        commit: SHA_TARGET,
        beta_release_id: "rel-beta-1",
        notes_digest: "sha256:n2",
      },
      onYouStep: () => "rejected",
    });
    try {
      await promoteRejected.startRun("run-promote-rej");
      const rec = await waitFor(() => promoteRejected.store.read("run-promote-rej"), hasEnded);
      await promoteRejected.driver.settled("run-promote-rej");
      expect(endOf(rec)).toBe("Rejected by owner");
      expect(calls).toEqual([]);
    } finally {
      await promoteRejected.releaseActions.close();
    }

    // 3) Promote with main moved -> stops before deploy/tag/records
    calls.length = 0;
    const promoteMoved = createHarness({
      home,
      kind: "promote",
      ports: makePorts(true),
      prepareValues: {
        version: "26.12.2701",
        commit: SHA_TARGET,
        beta_release_id: "rel-beta-1",
        notes_digest: "sha256:n2",
      },
      onYouStep: () => "approved",
    });
    try {
      await promoteMoved.startRun("run-promote-moved");
      const rec = await waitFor(() => promoteMoved.store.read("run-promote-moved"), hasEnded);
      await promoteMoved.driver.settled("run-promote-moved");
      expect(endOf(rec)).toBe("Main moved");
      expect(calls).toEqual(["check:aaaaaa"]);
    } finally {
      await promoteMoved.releaseActions.close();
    }

    // 4) Roll back happy path (owner approves, restores, writes records without tag push)
    calls.length = 0;
    const rollback = createHarness({
      home,
      kind: "rollback",
      ports: makePorts(false),
      prepareValues: {
        target_version: "26.12.2603",
        commit: SHA_TARGET,
        target_release_id: "rel-prev",
        notes_digest: "sha256:rb1",
      },
      onYouStep: () => "approved",
    });
    try {
      await rollback.startRun("run-rollback-1");
      const rec = await waitFor(() => rollback.store.read("run-rollback-1"), hasEnded);
      await rollback.driver.settled("run-rollback-1");
      expect(endOf(rec)).toBe("Done");
      expect(calls).toEqual(["check:aaaaaa", "deploy:26.12.2603", "records:26.12.2603:none"]);
    } finally {
      await rollback.releaseActions.close();
    }
  });

  it("never retries a started side effect after crash recovery and routes unknown outcome to owner resolution", async () => {
    const home = await mkdtemp(join(tmpdir(), "vorteo-m8-fence-"));
    tempDirs.push(home);
    let publishBeforeCrash = 0;
    let publishAfterRecovery = 0;
    let recordsCalls = 0;
    const youSteps: string[] = [];
    const runId = "run-beta-crash";
    const tagTicket = { place: "6", try: 1, attempt: 1 };

    let releaseHungTag = () => {};
    const hungTagPromise = new Promise<never>(() => {
      releaseHungTag = () => {};
    });
    void releaseHungTag;

    const crashedPorts: ReleaseActionPorts = {
      async checkMainUnmoved() {
        return { kind: "unmoved" };
      },
      async deployAndVerify() {
        return { kind: "verified", artifactDigest: "sha256:ok" };
      },
      async publishTag() {
        publishBeforeCrash += 1;
        return hungTagPromise;
      },
      async writeRecords() {
        recordsCalls += 1;
        return { kind: "recorded", recordsCommit: SHA_RECORDS };
      },
    };

    const first = createHarness({
      home,
      kind: "beta",
      ports: crashedPorts,
      prepareValues: { version: "26.12.2701-beta", commit: SHA_TARGET, notes_digest: "sha256:n1" },
    });

    await first.startRun(runId);
    // Wait until the atomic "started" receipt is on disk for Publish beta tag (simulating crash mid-push).
    const startedReceipt = await waitFor(
      () =>
        readReleaseReceipt(first.store.stepDirectory(runId, tagTicket), {
          action: RELEASE_PUBLISH_TAG_ACTION,
          idempotencyKey: stepKey(runId, tagTicket),
        }),
      (r) => r?.status === "started",
    );
    expect(startedReceipt?.status).toBe("started");
    expect(publishBeforeCrash).toBe(1);

    // Boot a brand-new driver and action doer on the same home and run crash recovery.
    const recoveredPorts: ReleaseActionPorts = {
      async checkMainUnmoved() {
        return { kind: "unmoved" };
      },
      async deployAndVerify() {
        return { kind: "verified", artifactDigest: "sha256:ok" };
      },
      async publishTag() {
        publishAfterRecovery += 1;
        return { kind: "published", tagName: "v26.12.2701-beta", tagObject: SHA_TAG };
      },
      async writeRecords() {
        recordsCalls += 1;
        return { kind: "recorded", recordsCommit: SHA_RECORDS };
      },
    };
    const recovered = createHarness({
      home,
      kind: "beta",
      ports: recoveredPorts,
      prepareValues: { version: "26.12.2701-beta", commit: SHA_TARGET, notes_digest: "sha256:n1" },
      onYouStep: (name) => {
        youSteps.push(name);
        return "abort";
      },
    });

    try {
      await recovered.driver.recover(runId);
      const rec = await waitFor(() => recovered.store.read(runId), hasEnded);
      await recovered.driver.settled(runId);
      expect(publishAfterRecovery).toBe(0);
      expect(recordsCalls).toBe(0);
      expect(youSteps).toEqual([RELEASE_STEP_NAMES.resolveUnknownTag]);
      expect(endOf(rec)).toBe("Aborted after unknown tag push");
    } finally {
      await recovered.releaseActions.close();
    }
  });

  it("replays completed receipts without re-running side effects and rejects symlinked receipts", async () => {
    const home = await mkdtemp(join(tmpdir(), "vorteo-m8-replay-"));
    tempDirs.push(home);
    let publishCalls = 0;

    const store = createRunRecordStore({ home });
    const tagTicket = { place: "6", try: 1, attempt: 1 };
    const runId = "run-beta-replay";

    const ports: ReleaseActionPorts = {
      async checkMainUnmoved() {
        return { kind: "unmoved" };
      },
      async deployAndVerify() {
        // Seed a completed receipt for the next step (simulating crash after terminal receipt write).
        await writeReleaseReceipt(store.stepDirectory(runId, tagTicket), {
          status: "completed",
          action: RELEASE_PUBLISH_TAG_ACTION,
          idempotencyKey: stepKey(runId, tagTicket),
          startedAt: "2026-12-27T18:30:00.000Z",
          finishedAt: "2026-12-27T18:30:05.000Z",
          outcome: "published",
          values: { tag_name: "v26.12.2701-beta", tag_object: SHA_TAG },
          summary: "Tag already pushed before crash",
        });
        return { kind: "verified", artifactDigest: "sha256:ok" };
      },
      async publishTag() {
        publishCalls += 1;
        return { kind: "published", tagName: "v26.12.2701-beta", tagObject: SHA_TAG };
      },
      async writeRecords({ tagName }) {
        expect(tagName).toBe("v26.12.2701-beta");
        return { kind: "recorded", recordsCommit: SHA_RECORDS };
      },
    };

    const harness = createHarness({
      home,
      kind: "beta",
      ports,
      prepareValues: { version: "26.12.2701-beta", commit: SHA_TARGET, notes_digest: "sha256:n1" },
    });
    try {
      await harness.startRun(runId);
      const rec = await waitFor(() => harness.store.read(runId), hasEnded);
      await harness.driver.settled(runId);
      expect(publishCalls).toBe(0);
      expect(endOf(rec)).toBe("Done");
    } finally {
      await harness.releaseActions.close();
    }

    // Symlinked receipt fails closed.
    const symDir = join(home, "sym-step");
    await mkdir(symDir, { recursive: true });
    const target = join(home, "external.json");
    await writeFile(target, "{}", "utf8");
    await symlink(target, releaseReceiptPath(symDir));
    await expect(
      readReleaseReceipt(symDir, {
        action: RELEASE_PUBLISH_TAG_ACTION,
        idempotencyKey: "k",
      }),
    ).rejects.toThrow(/symlinked/i);
  });
});
