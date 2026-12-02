import type { FactoryChip } from "@/components/sidebar/factory-card-roles";
import type { FactoryQueueIssue } from "@/components/sidebar/factory-card-model";
import type {
  FactoryLeanStatus,
  FactoryLeanView,
} from "../../../../../../plugins/factory/shared/lean";

type IssueLine = FactoryLeanStatus["issues"][number];

const LEAN_TILE_ROLES = [
  ["factory-intake", "sidebar.factoryCard.leanTiles.lead"],
  ["factory-mechanic", "sidebar.factoryCard.leanTiles.mechanic"],
] as const;

export function leanTiles(
  chips: readonly FactoryChip[],
  t: (key: string) => string,
): FactoryChip[] {
  return LEAN_TILE_ROLES.map(([key, labelKey]) => {
    const chip = chips.find((item) => item.key === key);
    return Object.assign({ entry: null, status: undefined }, chip, {
      key,
      label: t(labelKey),
      isRole: true,
    });
  });
}

const QUEUE_STAGES: Readonly<Record<string, NonNullable<FactoryQueueIssue["stage"]>>> = {
  claimed: "planning",
  planning: "planning",
  "plan-ready": "planning",
  building: "building",
  checks: "building",
  review: "review",
  repair: "repair",
  accepting: "review",
  "sent-back": "repair",
  approved: "merging",
  merged: "merging",
  parked: "blocked",
  blocked: "blocked",
};

export function leanStageBarIssues(lines: readonly IssueLine[]): FactoryQueueIssue[] {
  return lines
    .filter((line) => line.stage !== "merged")
    .map((line) => ({
      number: line.issue,
      title: line.title,
      stage: QUEUE_STAGES[line.stage] ?? "queued",
      label: "running",
      url: "",
      pr: null,
      agents: [],
    }));
}

export function leanMachineName(installation: string, machines: FactoryLeanView["machines"]) {
  return (
    machines.find((machine) => machine.installation === installation)?.friendlyName ||
    installation.split("/")[0] ||
    installation
  );
}

export interface LeanRunner {
  agentId: string;
  serverId: string | null;
  role: "builder" | "reviewer";
  machine: string | null;
}

export function leanRunnerGroups(
  status: FactoryLeanStatus | null,
  view: FactoryLeanView | null,
  serverId: string,
) {
  const machines = view?.machines ?? [];
  return (status?.issues ?? view?.inFlight ?? []).flatMap((line) => {
    const runners = (line.runners ?? (line.runner ? [line.runner] : [])).flatMap(
      (runner): LeanRunner[] => {
        if (runner.role !== "lead" && runner.role !== "reviewer") return [];
        const installation =
          runner.installation ?? (runner.role === "lead" ? line.installation : null);
        const machine = machines.find((item) => item.installation === installation);
        const local =
          !installation ||
          (status ? installation === status.installation : installation.startsWith(serverId + "/"));
        return [
          {
            agentId: runner.agentId,
            role: runner.role === "lead" ? "builder" : "reviewer",
            serverId: runner.serverId ?? (local ? serverId : (machine?.serverId ?? null)),
            machine:
              runner.friendlyName ||
              (installation ? leanMachineName(installation, machines) : null),
          },
        ];
      },
    );
    return runners.length ? [{ issue: line.issue, title: line.title, runners }] : [];
  });
}

export type LeanRunnerGroup = ReturnType<typeof leanRunnerGroups>[number];

export function leanHealthAlerts(status: FactoryLeanStatus | null, view: FactoryLeanView | null) {
  return [
    ...new Set([
      ...(status?.alerts ?? []),
      ...(view?.health.alerts ?? []),
      ...(!view?.recipe.valid && view?.recipe.error ? [view.recipe.error] : []),
    ]),
  ];
}
