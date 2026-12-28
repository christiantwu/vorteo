import { lstat } from "node:fs/promises";
import path from "node:path";
import {
  isTrouble,
  normalOutcomes,
  stepsOf,
  type SavedGraph,
} from "@getpaseo/protocol/saved-graph";
import { z } from "zod";
import { withTimeout } from "../../../../utils/promise-timeout.js";
import { writeFileAtomic } from "../../../atomic-file.js";
import { readBoundedRegularFile } from "../../../bounded-file-read.js";
import { advance, follow } from "../../../runs/practice/follow.js";
import { createPracticeLog } from "../../../runs/practice/log.js";
import {
  emptyHistory,
  isAbout,
  MATCHES_NEEDED,
  reportOf,
  takeEntry,
  type PracticeReport,
  type PracticeRun,
  type PracticeSubject,
} from "../../../runs/practice/report.js";
import { TOLD } from "./evidence.js";
import { FACTORY_RULES } from "./rules.js";

/**
 * Which saved graph a project's issues are followed through. The file is this Host's own, apart
 * from Factory's policy in Git, and a Vorteo from before practice mode never reads it.
 */

const bindingSchema = z.strictObject({
  repository: z.string().min(1),
  graph: z.strictObject({ id: z.string().min(1), version: z.number().int().positive() }),
  mode: z.string(),
  setAt: z.string().min(1),
});

const fileSchema = z.strictObject({
  version: z.literal(1),
  projects: z.record(z.string(), z.unknown()),
});

/** The version of a saved graph that was chosen for a project, and when. */
export type GraphBinding = Pick<z.infer<typeof bindingSchema>, "graph" | "setAt">;

/** One entry for each project of a Host, so far more than there will ever be. */
const MAX_FILE_BYTES = 1024 * 1024;
/** Everything seen of an issue waits behind this, and so does the owner's app. */
const TIME_LIMIT_MS = 1000;

export interface BoundProject {
  projectId: string;
  repository: string;
}

/** Practice or qualified live mode is on only when verified in full. Anything else refuses. */
export type BindingVerdict =
  | { kind: "none" }
  | { kind: "practice"; binding: GraphBinding }
  | { kind: "live"; binding: GraphBinding }
  | { kind: "refused"; reason: string; binding?: GraphBinding };

export type PracticeReportSummary = Pick<
  PracticeReport,
  "subject" | "matchedInARow" | "matchesNeeded"
> & {
  /** Number of concluded runs claiming a match whose recorded deeds contradict graph replay. */
  replayContradictions?: number;
};

export interface VerifiedPracticeReport extends PracticeReport {
  /** Always 0 on returned reports; any contradiction throws fail-closed during replay. */
  replayContradictions: 0;
  verifiedFromReplay: true;
}

export interface LiveQualificationInput {
  graph: SavedGraph;
  /** Persisted practice report verified for this project. Null fails closed. */
  report: PracticeReportSummary | null;
  /** Rules version required for the report. Defaults to `FACTORY_RULES.version`. */
  expectedRulesVersion?: number;
  /** Caller must explicitly request live mode. */
  explicitLiveRequest: boolean;
}

export type LiveQualificationVerdict = { ok: true } | { ok: false; reason: string };

/** Why a graph may not run live for a project. Null only when every 20-match gate holds. */
export function whyNotLive({
  graph,
  report,
  expectedRulesVersion = FACTORY_RULES.version,
  explicitLiveRequest,
}: LiveQualificationInput): string | null {
  if (!explicitLiveRequest) {
    return "Live mode must be requested explicitly.";
  }
  const graphProblem = whyNotFollowable(graph);
  if (graphProblem !== null) return graphProblem;
  if (!report?.subject) {
    return "No verified practice report exists for this graph.";
  }
  if ((report.replayContradictions ?? 0) > 0) {
    return "The practice log contains a claimed match whose steps contradict graph replay.";
  }
  const { subject, matchedInARow, matchesNeeded } = report;
  if (subject.graph.id !== graph.id || subject.graph.version !== graph.version) {
    return `The practice report is for "${subject.graph.id}" version ${subject.graph.version}, not "${graph.id}" version ${graph.version}.`;
  }
  if (subject.rules !== expectedRulesVersion) {
    return `The practice report used rules version ${subject.rules}, not ${expectedRulesVersion}.`;
  }
  if (
    !Number.isSafeInteger(matchedInARow) ||
    !Number.isSafeInteger(matchesNeeded) ||
    matchesNeeded < MATCHES_NEEDED
  ) {
    return "The practice report could not be verified.";
  }
  if (matchedInARow < matchesNeeded) {
    return `Live mode requires ${matchesNeeded} consecutive matched issues in practice mode; "${graph.id}" version ${graph.version} has ${matchedInARow}.`;
  }
  return null;
}

export function canBindLive(input: LiveQualificationInput): LiveQualificationVerdict {
  const reason = whyNotLive(input);
  return reason === null ? { ok: true } : { ok: false, reason };
}

function replayMatched(graph: SavedGraph, run: PracticeRun): boolean {
  let state = advance(graph, [], run.began.at);
  for (const { deed, at } of run.deeds) {
    const next = follow(graph, state, { deed, cutShort: FACTORY_RULES.cutShort, at });
    if (next.kind === "different") return false;
    state = next;
  }
  return state.standing.kind === "ended" && run.deeds.some(({ deed }) => deed.basis === "seen");
}

/**
 * Re-reads and replays a project's persisted `comparisons.jsonl` for one exact `(graphId, version)`
 * to compute its verified practice report. Throws fail-closed on damaged logs, symlinks, invalid
 * project ids, or any claimed match whose recorded deeds contradict graph replay.
 */
export async function readVerifiedPracticeReport({
  home,
  project,
  graph,
  loadGraph,
  rulesVersion = FACTORY_RULES.version,
}: {
  home: string;
  project: BoundProject;
  graph: GraphBinding["graph"];
  loadGraph(id: string, version: number): Promise<SavedGraph>;
  rulesVersion?: number;
}): Promise<VerifiedPracticeReport> {
  if (!/^\w[\w.-]*$/u.test(project.projectId)) throw new Error("Invalid project identifier.");
  const directory = path.join(home, "graph-practice", project.projectId);
  const log = createPracticeLog(directory);
  const told = await log.load((entries) => {
    const history = emptyHistory();
    for (const entry of entries) takeEntry(history, entry);
    return history;
  });
  const isOurs = ({ began }: PracticeRun) =>
    began.repository.toLowerCase() === project.repository.toLowerCase();
  const ours = {
    runs: new Map([...told.runs].filter(([, run]) => isOurs(run))),
    concluded: told.concluded.filter(isOurs),
  };
  const savedGraph = await loadGraph(graph.id, graph.version);
  const subject: PracticeSubject = { graph, rules: rulesVersion };
  const proven = new Set<string>();
  for (const run of ours.concluded) {
    if (run.result?.result.kind !== "matched" || !isAbout(run, subject)) continue;
    if (!replayMatched(savedGraph, run)) {
      throw new Error(
        `The practice log contains a claimed match (${run.began.runId}) whose recorded steps contradict replay against "${graph.id}" version ${graph.version}.`,
      );
    }
    proven.add(run.began.runId);
  }
  return {
    ...reportOf(ours, { subject, paths: FACTORY_RULES.paths, proven }),
    replayContradictions: 0,
    verifiedFromReplay: true,
  };
}

const UNREADABLE_FILE = "The file of graph bindings cannot be read.";

/** Why a mode cannot be chosen. Only looking on exists. */
export function whyNotMode(mode: string): string {
  return `This Vorteo can only practice with a graph, and the mode is "${mode}".`;
}

/** What the graph lacks for Factory's work to be followed through it. Null when it has it all. */
export function whyNotFollowable(graph: SavedGraph): string | null {
  const steps = stepsOf(graph.items);
  for (const [name, outcomes] of Object.entries(TOLD)) {
    const step = steps.find((each) => each.name === name);
    if (!step) return `The graph has no step "${name}".`;
    const known = new Set([...normalOutcomes(step), ...step.again]);
    // Trouble may come from any step, whether the graph makes something of it or not.
    const missing = outcomes.find((outcome) => !isTrouble(outcome) && !known.has(outcome));
    if (missing) return `The step "${name}" has no outcome "${missing}".`;
    const unknown = step.gives.find((value) => !(name === "Plan" && value === "files"));
    if (unknown) return `The step "${name}" must give "${unknown}", which Factory does not have.`;
  }
  return null;
}

export function createGraphBindings({
  home,
  loadGraph,
  allowLiveMode = false,
  expectedRulesVersion = FACTORY_RULES.version,
}: {
  home: string;
  loadGraph(id: string, version: number): Promise<SavedGraph>;
  /**
   * Enables `mode: "live"` verification by freshly replaying the persisted practice log on disk on
   * every `bindLive()` and `read()`. Defaults to false so practice-only callers fail closed.
   */
  allowLiveMode?: boolean;
  expectedRulesVersion?: number;
}) {
  const file = path.join(home, "factory", "graph-bindings.json");

  const inTime = <Value>(reading: Promise<Value>): Promise<Value> =>
    withTimeout(reading, TIME_LIMIT_MS, "The graph binding was not read in time.");

  function isMissing(): Promise<boolean> {
    return lstat(file).then(
      () => false,
      (error: unknown) => error instanceof Error && "code" in error && error.code === "ENOENT",
    );
  }

  /** "missing" only while there is no file. Whatever one holds that is no such file is unreadable. */
  async function readAll(): Promise<z.infer<typeof fileSchema> | "missing" | "unreadable"> {
    const read = await readBoundedRegularFile(file, MAX_FILE_BYTES);
    if (!read) return (await isMissing()) ? "missing" : "unreadable";
    try {
      return fileSchema.parse(JSON.parse(read.text));
    } catch {
      return "unreadable";
    }
  }

  /** Why a version of a graph cannot be practiced with. Null when it can. */
  async function whyNotUsable({ id, version }: GraphBinding["graph"]): Promise<string | null> {
    const graph = await loadGraph(id, version).catch((error: Error) => error);
    return graph instanceof Error ? graph.message : whyNotFollowable(graph);
  }

  async function whyLiveRefused(
    project: BoundProject,
    graphRef: GraphBinding["graph"],
    explicitLiveRequest: boolean,
  ): Promise<string | null> {
    if (!explicitLiveRequest) return "Live mode must be requested explicitly.";
    if (!allowLiveMode) return whyNotMode("live");
    const graph = await loadGraph(graphRef.id, graphRef.version).catch((error: unknown) =>
      error instanceof Error ? error : new Error(String(error)),
    );
    if (graph instanceof Error) return graph.message;
    let report: VerifiedPracticeReport;
    try {
      report = await readVerifiedPracticeReport({
        home,
        project,
        graph: graphRef,
        loadGraph,
        rulesVersion: expectedRulesVersion,
      });
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    return whyNotLive({ graph, report, expectedRulesVersion, explicitLiveRequest });
  }

  async function verdictOn(project: BoundProject): Promise<BindingVerdict> {
    const { projectId, repository } = project;
    const saved = await readAll();
    if (saved === "missing") return { kind: "none" };
    if (saved === "unreadable") return { kind: "refused", reason: UNREADABLE_FILE };
    if (!Object.hasOwn(saved.projects, projectId)) return { kind: "none" };
    const entry = bindingSchema.safeParse(saved.projects[projectId]);
    if (!entry.success)
      return { kind: "refused", reason: "The project's graph binding cannot be read." };
    const { graph, mode, repository: boundTo, setAt } = entry.data;
    const binding = { graph, setAt };
    if (mode !== "practice" && mode !== "live") {
      return { kind: "refused", reason: whyNotMode(mode), binding };
    }
    if (boundTo.toLowerCase() !== repository.toLowerCase()) {
      return {
        kind: "refused",
        reason: `The graph was chosen while the project was ${boundTo}.`,
        binding,
      };
    }
    if (mode === "practice") {
      const reason = await whyNotUsable(graph);
      return reason === null ? { kind: "practice", binding } : { kind: "refused", reason, binding };
    }
    const reason = await whyLiveRefused(project, graph, true);
    return reason === null ? { kind: "live", binding } : { kind: "refused", reason, binding };
  }

  /**
   * Puts one project's entry in, or takes it out. A file that cannot be read is left as it is, and
   * so is one that could not be read afterwards. The caller waits for one change before it makes
   * the next, or the first would be lost.
   */
  async function change(
    projectId: string,
    entry: z.infer<typeof bindingSchema> | null,
  ): Promise<void> {
    const saved = await inTime(readAll());
    if (saved === "unreadable") throw new Error(UNREADABLE_FILE);
    const others = Object.entries(saved === "missing" ? {} : saved.projects).filter(
      ([id]) => id !== projectId,
    );
    const projects = Object.fromEntries(entry ? [...others, [projectId, entry]] : others);
    const text = `${JSON.stringify({ version: 1, projects }, null, 2)}\n`;
    if (Buffer.byteLength(text) > MAX_FILE_BYTES)
      throw new Error("The file of graph bindings would become too large to be read.");
    await writeFileAtomic(file, text);
  }

  return {
    /** Rejects when no answer comes in time. What is read after that is never looked at. */
    read: (project: BoundProject): Promise<BindingVerdict> => inTime(verdictOn(project)),
    whyNotUsable: (graph: GraphBinding["graph"]) => inTime(whyNotUsable(graph)),
    /** Written for practice and nothing else. Whether the graph can be used is asked before. */
    practice: ({ projectId, repository }: BoundProject, { graph, setAt }: GraphBinding) =>
      change(projectId, { repository, graph, mode: "practice", setAt }),
    /**
     * Switches a project to `mode: "live"` only after verifying followability, explicit live
     * request, and 20 consecutive distinct matched issues on the exact `(graphId, version)` from a
     * fresh replay of the persisted practice log.
     */
    async bindLive(
      project: BoundProject,
      binding: GraphBinding,
      options: { explicitLiveRequest: boolean },
    ): Promise<BindingVerdict> {
      const reason = await inTime(
        whyLiveRefused(project, binding.graph, options.explicitLiveRequest),
      );
      if (reason !== null) return { kind: "refused", reason, binding };
      try {
        await change(project.projectId, {
          repository: project.repository,
          graph: binding.graph,
          mode: "live",
          setAt: binding.setAt,
        });
      } catch (error) {
        return {
          kind: "refused",
          reason: error instanceof Error ? error.message : String(error),
          binding,
        };
      }
      return { kind: "live", binding };
    },
    remove: (projectId: string) => change(projectId, null),
  };
}
export type GraphBindings = ReturnType<typeof createGraphBindings>;
