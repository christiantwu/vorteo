import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { SavedGraph } from "@getpaseo/protocol/saved-graph";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createPracticeLog, type PracticeEntry } from "../../../runs/practice/log.js";
import {
  canBindLive,
  createGraphBindings,
  readVerifiedPracticeReport,
  whyNotFollowable,
} from "./binding.js";
import { ONE_ISSUE_GRAPH } from "./one-issue.js";
import { FACTORY_RULES } from "./rules.js";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "paseo-graph-binding-"));
  await mkdir(path.join(home, "factory"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

const project = { projectId: "project", repository: "example/synthetic" };
const GOOD = {
  repository: "Example/Synthetic",
  graph: { id: ONE_ISSUE_GRAPH.id, version: 1 },
  mode: "practice",
  setAt: "2026-12-24T00:00:00.000Z",
};

function read(graph: SavedGraph = ONE_ISSUE_GRAPH) {
  const loadGraph = async (id: string, version: number) => {
    if (id !== graph.id || version !== graph.version) throw new Error("No such version.");
    return graph;
  };
  return createGraphBindings({ home, loadGraph }).read(project);
}

async function write(content: unknown): Promise<void> {
  const text = typeof content === "string" ? content : JSON.stringify(content);
  await writeFile(path.join(home, "factory", "graph-bindings.json"), text);
}

it("practices only with a graph chosen for this project", async () => {
  expect(await read()).toEqual({ kind: "none" });
  await write({ version: 1, projects: { other: GOOD } });
  expect(await read()).toEqual({ kind: "none" });
  await write({ version: 1, projects: { project: GOOD } });
  const { graph, setAt } = GOOD;
  expect(await read()).toEqual({ kind: "practice", binding: { graph, setAt } });
});

const withoutMerge = { ...ONE_ISSUE_GRAPH, items: ONE_ISSUE_GRAPH.items.slice(0, 1) };
const renamed: SavedGraph = JSON.parse(
  JSON.stringify(ONE_ISSUE_GRAPH).replaceAll('"changes needed"', '"rework"'),
);

it.each([
  { why: "a mode that would act", entry: { ...GOOD, mode: "live" }, names: '"live"' },
  { why: "a field it does not know", entry: { ...GOOD, canMerge: true }, names: "cannot be read" },
  { why: "another repository", entry: { ...GOOD, repository: "a/b" }, names: "a/b" },
  {
    why: "a version nobody saved",
    entry: { ...GOOD, graph: { ...GOOD.graph, version: 2 } },
    names: "No such version",
  },
  { why: "a graph without a step", graph: withoutMerge, names: '"Build"' },
  { why: "a step without an outcome", graph: renamed, names: '"changes needed"' },
])("stays off for $why, and says so", async ({ entry = GOOD, graph, names }) => {
  await write({ version: 1, projects: { project: entry } });
  const reason = expect.stringContaining(names);
  expect(await read(graph)).toMatchObject({ kind: "refused", reason });
});

it("stays off when the file is damaged, or is only a link to one", async () => {
  await write("{ not json");
  expect(await read()).toMatchObject({ kind: "refused" });
  const elsewhere = path.join(home, "elsewhere.json");
  await writeFile(elsewhere, JSON.stringify({ version: 1, projects: { project: GOOD } }));
  await rm(path.join(home, "factory", "graph-bindings.json"));
  await symlink(elsewhere, path.join(home, "factory", "graph-bindings.json"));
  expect(await read()).toMatchObject({ kind: "refused" });
});

async function writeMatchedIssues(
  count: number,
  {
    version = 1,
    sameIssue = false,
    breakAt,
  }: { version?: number; sameIssue?: boolean; breakAt?: number } = {},
) {
  const dir = path.join(home, "graph-practice", project.projectId);
  const log = createPracticeLog(dir);
  const at = "2026-12-25T00:00:00.000Z";
  const graph = { id: ONE_ISSUE_GRAPH.id, version };
  const happyDeeds = [
    {
      step: "Plan",
      outcome: "ready",
      on: "plan-1",
      thread: "builder",
      values: { files: ["a.ts"] },
      basis: "seen" as const,
    },
    {
      step: "Clear to build",
      outcome: "clear",
      on: "plan-1",
      thread: null,
      values: {},
      basis: "seen" as const,
    },
    {
      step: "Build",
      outcome: "done",
      on: "head-1",
      thread: "builder",
      values: {},
      basis: "seen" as const,
    },
    {
      step: "Checks",
      outcome: "passed",
      on: "head-1",
      thread: null,
      values: {},
      basis: "seen" as const,
    },
    {
      step: "Review",
      outcome: "approved",
      on: "head-1",
      thread: "reviewer",
      values: {},
      basis: "seen" as const,
    },
    {
      step: "Checks after review",
      outcome: "passed",
      on: "head-1",
      thread: null,
      values: {},
      basis: "inferred" as const,
    },
    {
      step: "Sensitive files",
      outcome: "none",
      on: "head-1",
      thread: null,
      values: {},
      basis: "seen" as const,
    },
    {
      step: "Existing tests",
      outcome: "unchanged",
      on: "head-1",
      thread: null,
      values: {},
      basis: "seen" as const,
    },
    {
      step: "Accept",
      outcome: "accepted",
      on: "head-1",
      thread: "foreman",
      values: {},
      basis: "seen" as const,
    },
    {
      step: "Merge",
      outcome: "merged",
      on: "head-1",
      thread: null,
      values: {},
      basis: "seen" as const,
    },
  ];
  const entries: PracticeEntry[] = [];
  for (let i = 1; i <= count; i++) {
    const issue = sameIssue ? 1 : i;
    const runId = `issue-${issue}-v${version}-${i}`;
    entries.push({
      entry: "began",
      at,
      runId,
      repository: project.repository,
      issue,
      claim: `claim-${i}`,
      graph,
      chosenAt: at,
      rules: FACTORY_RULES.version,
    });
    if (breakAt === i) {
      entries.push({
        entry: "result",
        at,
        runId,
        result: {
          kind: "different",
          by: "order",
          did: "Merge",
          wanted: "Accept",
          on: "head-1",
          intended: false,
        },
      });
      entries.push({ entry: "closed", at, runId });
      continue;
    }
    for (const deed of happyDeeds) entries.push({ entry: "did", at, runId, deed });
    entries.push({ entry: "result", at, runId, result: { kind: "matched" } });
    entries.push({ entry: "closed", at, runId });
  }
  await log.load(() => undefined);
  await log.append(entries);
}

it("gates mode live strictly on 20 consecutive distinct verified practice matches for the exact version", async () => {
  expect(whyNotFollowable(ONE_ISSUE_GRAPH)).toBeNull();
  const loadGraph = async (id: string, version: number): Promise<SavedGraph> => {
    if (id !== ONE_ISSUE_GRAPH.id || (version !== 1 && version !== 2)) {
      throw new Error("No such version.");
    }
    return { ...ONE_ISSUE_GRAPH, version };
  };
  const openLiveBindings = () =>
    createGraphBindings({
      home,
      loadGraph,
      allowLiveMode: true,
    });

  const bindingV1 = {
    graph: { id: ONE_ISSUE_GRAPH.id, version: 1 },
    setAt: "2026-12-26T00:00:00.000Z",
  };
  const bindingV2 = {
    graph: { id: ONE_ISSUE_GRAPH.id, version: 2 },
    setAt: "2026-12-26T00:00:00.000Z",
  };

  // Pure helper checks: 19 matches refused, wrong version refused, explicitLiveRequest false refused.
  expect(
    canBindLive({
      graph: ONE_ISSUE_GRAPH,
      report: {
        subject: { graph: { id: ONE_ISSUE_GRAPH.id, version: 1 }, rules: FACTORY_RULES.version },
        matchedInARow: 19,
        matchesNeeded: 20,
      },
      explicitLiveRequest: true,
    }),
  ).toMatchObject({ ok: false, reason: expect.stringContaining("20") });
  expect(
    canBindLive({
      graph: { ...ONE_ISSUE_GRAPH, version: 2 },
      report: {
        subject: { graph: { id: ONE_ISSUE_GRAPH.id, version: 1 }, rules: FACTORY_RULES.version },
        matchedInARow: 20,
        matchesNeeded: 20,
      },
      explicitLiveRequest: true,
    }),
  ).toMatchObject({ ok: false, reason: expect.stringContaining("version 1") });
  expect(
    canBindLive({
      graph: ONE_ISSUE_GRAPH,
      report: {
        subject: { graph: { id: ONE_ISSUE_GRAPH.id, version: 1 }, rules: FACTORY_RULES.version },
        matchedInARow: 20,
        matchesNeeded: 20,
      },
      explicitLiveRequest: false,
    }),
  ).toMatchObject({ ok: false, reason: expect.stringContaining("explicitly") });

  // Disk-backed: 19 matches refused and writes nothing.
  await writeMatchedIssues(19);
  const bindings = openLiveBindings();
  expect(await bindings.bindLive(project, bindingV1, { explicitLiveRequest: true })).toMatchObject({
    kind: "refused",
    reason: expect.stringContaining("19"),
  });
  expect(await bindings.read(project)).toEqual({ kind: "none" });

  // Hand-edited live binding with only 19 matches is refused on read.
  await write({ version: 1, projects: { project: { ...GOOD, mode: "live" } } });
  expect(await bindings.read(project)).toMatchObject({ kind: "refused" });
  await rm(path.join(home, "factory", "graph-bindings.json"));

  // 20 matches on the SAME issue counts only as 1 distinct issue -> refused.
  await rm(path.join(home, "graph-practice"), { recursive: true, force: true });
  await writeMatchedIssues(20, { sameIssue: true });
  expect(await bindings.bindLive(project, bindingV1, { explicitLiveRequest: true })).toMatchObject({
    kind: "refused",
    reason: expect.stringContaining("has 1"),
  });

  // 20 matches with a breaking difference at #15 -> streak is 5 -> refused.
  await rm(path.join(home, "graph-practice"), { recursive: true, force: true });
  await writeMatchedIssues(20, { breakAt: 15 });
  expect(await bindings.bindLive(project, bindingV1, { explicitLiveRequest: true })).toMatchObject({
    kind: "refused",
    reason: expect.stringContaining("has 5"),
  });

  // Corrupt comparisons.jsonl -> refused fail-closed.
  await writeFile(
    path.join(home, "graph-practice", project.projectId, "comparisons.jsonl"),
    "{corrupt json\n",
  );
  expect(await bindings.bindLive(project, bindingV1, { explicitLiveRequest: true })).toMatchObject({
    kind: "refused",
  });

  // Valid 20 consecutive distinct matched issues on version 1:
  // - version 2 is still refused
  // - explicitLiveRequest: false is still refused
  // - version 1 with explicitLiveRequest: true succeeds and persists across reload!
  await rm(path.join(home, "graph-practice"), { recursive: true, force: true });
  await writeMatchedIssues(20, { version: 1 });
  expect(await bindings.bindLive(project, bindingV2, { explicitLiveRequest: true })).toMatchObject({
    kind: "refused",
  });
  expect(await bindings.bindLive(project, bindingV1, { explicitLiveRequest: false })).toMatchObject(
    { kind: "refused" },
  );
  expect(await bindings.bindLive(project, bindingV1, { explicitLiveRequest: true })).toEqual({
    kind: "live",
    binding: bindingV1,
  });

  // Reloading from disk with a fresh bindings instance verifies qualification and returns live.
  expect(await openLiveBindings().read(project)).toEqual({
    kind: "live",
    binding: bindingV1,
  });

  // B8: Replay-contradicted claimed match appended after 20 valid matches MUST fail closed!
  const log = createPracticeLog(path.join(home, "graph-practice", project.projectId));
  await log.load(() => undefined);
  const at = "2026-12-25T01:00:00.000Z";
  await log.append([
    {
      entry: "began",
      at,
      runId: "impossible-match-21",
      repository: project.repository,
      issue: 21,
      claim: "claim-21",
      graph: { id: ONE_ISSUE_GRAPH.id, version: 1 },
      chosenAt: at,
      rules: FACTORY_RULES.version,
    },
    {
      entry: "did",
      at,
      runId: "impossible-match-21",
      deed: {
        step: "Merge",
        outcome: "merged",
        on: "head-1",
        thread: null,
        values: {},
        basis: "seen",
      },
    },
    { entry: "result", at, runId: "impossible-match-21", result: { kind: "matched" } },
    { entry: "closed", at, runId: "impossible-match-21" },
  ]);

  // Fresh replay immediately invalidates both read() and bindLive() and throws on direct report read.
  await expect(
    readVerifiedPracticeReport({ home, project, graph: bindingV1.graph, loadGraph }),
  ).rejects.toThrow("contradict replay");
  expect(await openLiveBindings().read(project)).toMatchObject({
    kind: "refused",
    reason: expect.stringContaining("contradict replay"),
  });
  expect(await bindings.bindLive(project, bindingV1, { explicitLiveRequest: true })).toMatchObject({
    kind: "refused",
    reason: expect.stringContaining("contradict replay"),
  });

  // Pure helper also rejects reports carrying replayContradictions > 0.
  expect(
    canBindLive({
      graph: ONE_ISSUE_GRAPH,
      report: {
        subject: { graph: { id: ONE_ISSUE_GRAPH.id, version: 1 }, rules: FACTORY_RULES.version },
        matchedInARow: 20,
        matchesNeeded: 20,
        replayContradictions: 1,
      },
      explicitLiveRequest: true,
    }),
  ).toMatchObject({ ok: false, reason: expect.stringContaining("contradict") });
});
