import type {
  QuestionToAsk,
  RunPorts,
  StepToCheck,
  StepToStart,
  StepToStop,
} from "../engine/driver.js";
import type { GraphStep, SavedGraph } from "../graph/schema.js";
import type { RunStart, StepLink } from "../record/moves.js";

/** One way of doing a step: a new or an existing thread, a command, a wait or a question for You. */
export interface DoerPort {
  /** Called again with the same ticket after a crash, and must not begin the step twice. */
  start(start: StepToStart): Promise<StepLink> | StepLink;
  stop(stop: StepToStop): Promise<void>;
  check(check: StepToCheck): Promise<void>;
}

export interface RunQuestions {
  askYou(question: QuestionToAsk): Promise<void>;
  runEnded(run: RunStart, end: string): Promise<void>;
}

export type DoerName = "agent" | "borrowed" | "check" | "wait" | "you";

export interface RunPortsOptions {
  loadGraph(id: string, version: number): Promise<SavedGraph>;
  doers: Record<DoerName, DoerPort>;
  /** Optional built-in action doer. Omitted by `openGraphRuns`, so ordinary runs refuse actions. */
  action?: DoerPort;
  questions: RunQuestions;
}

/** Null for a doer nothing can do yet. */
export function doerNameOf(step: GraphStep): DoerName | null {
  const { doer } = step;
  if (doer.by === "agent-profile") return "agent";
  if (doer.by === "existing-thread") return "borrowed";
  if (doer.by === "you") return "you";
  if (doer.by === "command" && doer.command.kind === "check") return "check";
  if (doer.by === "command" && doer.command.kind === "wait") return "wait";
  return null;
}

/** A step whose place no longer holds a step is told apart by what its start was tied to. */
function doerNameOfLink(link: StepLink | null): DoerName | null {
  if (link?.kind === "thread") return "agent";
  if (link?.kind === "queue") return "borrowed";
  if (link?.kind === "question") return "you";
  if (link?.kind === "command") return "check";
  return null;
}

/** The steps of a graph that no doer here can do, by name. */
export function stepsWithoutDoer(
  graph: SavedGraph,
  options: { hasActionDoer?: boolean } = {},
): string[] {
  return stepNames(
    graph,
    (step) =>
      !doerNameOf(step) &&
      !(options.hasActionDoer && step.doer.by === "command" && step.doer.command.kind === "action"),
  );
}

/** The steps of a graph that an existing thread does, by name. */
export function borrowingSteps(graph: SavedGraph): string[] {
  return stepNames(graph, (step) => step.doer.by === "existing-thread");
}

/** The steps of a graph that run a command, by name. */
export function commandSteps(graph: SavedGraph): string[] {
  return stepNames(graph, (step) => step.doer.by === "command");
}

/** The steps of a graph that run a command which changes something outside, by name. */
export function changeSteps(graph: SavedGraph): string[] {
  return stepNames(graph, ({ doer }) => doer.by === "command" && doer.command.kind === "change");
}

function stepNames(graph: SavedGraph, wanted: (step: GraphStep) => boolean): string[] {
  const names: string[] = [];
  const visit = (items: SavedGraph["items"]): void => {
    for (const item of items) {
      if (item.kind === "step") {
        if (wanted(item)) names.push(item.name);
      } else if (item.kind === "choose") {
        for (const path of item.paths) visit(path.items);
      } else if (item.kind === "together") {
        for (const side of item.sides) visit(side.items);
      } else if (item.kind === "repeat" || item.kind === "for-each") {
        visit(item.items);
      }
    }
  };
  visit(graph.items);
  return names;
}

/** Sends each step to the port for its doer. */
export function createRunPorts({ loadGraph, doers, action, questions }: RunPortsOptions): RunPorts {
  function isAction(step: GraphStep): boolean {
    return step.doer.by === "command" && step.doer.command.kind === "action";
  }

  function portFor(step: GraphStep): DoerPort {
    if (isAction(step) && action) return action;
    const name = doerNameOf(step);
    if (!name) throw new Error(`Nothing can do the step "${step.name}" yet.`);
    return doers[name];
  }

  return {
    loadGraph,
    async startStep(start) {
      return portFor(start.step).start(start);
    },
    async stopStep(stop) {
      if (stop.step && isAction(stop.step) && action) {
        await action.stop(stop);
        return;
      }
      if (!stop.step && stop.link?.kind === "command" && action) {
        await Promise.all([doers.check.stop(stop), action.stop(stop)]);
        return;
      }
      const name = stop.step ? doerNameOf(stop.step) : doerNameOfLink(stop.link);
      // A step that never began has nothing to stop.
      if (name) await doers[name].stop(stop);
    },
    askYou: (question) => questions.askYou(question),
    async checkStep(check) {
      await portFor(check.step).check(check);
    },
    async runEnded(run, end) {
      await questions.runEnded(run, end);
    },
  };
}
