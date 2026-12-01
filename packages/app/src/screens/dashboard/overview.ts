import type { DashboardSample } from "@getpaseo/protocol/messages";
import { combineDashboardSources, type DashboardSource } from "./combined";
import { DASHBOARD_HOUR_MS, getDashboardWindow, latestDashboardSamplesByHour } from "./history";

const UTC_DAY_MS = 24 * DASHBOARD_HOUR_MS;
const FRESH_MS = 2 * DASHBOARD_HOUR_MS;
const FACTORY_REPOSITORY = /^(?:issueClosures|factory-[^:]+):([^:]+)$/;

export interface DashboardOverviewSource extends DashboardSource {
  label: string;
  online: boolean;
}

interface SourceObservation {
  source: DashboardOverviewSource;
  sample?: DashboardSample;
}

function observationTime(sample: DashboardSample): number {
  return Date.parse(sample.at);
}

function freshObservation(sample: DashboardSample | undefined, now: number) {
  if (!sample) return undefined;
  const elapsed = now - observationTime(sample);
  return elapsed >= 0 && elapsed < FRESH_MS ? sample : undefined;
}

function utcDay(time: number): number {
  return Math.floor(time / UTC_DAY_MS);
}

function factoryTotals(
  observations: readonly SourceObservation[],
  expectedRepositories: number,
  now: number,
  metric: "issueClosures" | "factory-blocked",
) {
  const byRepo = new Map<string, { at: number; value: number; sourceId: string }>();
  for (const { source, sample } of observations) {
    if (!sample) continue;
    const at = observationTime(sample);
    if (metric === "issueClosures" && utcDay(at) !== utcDay(now)) continue;
    for (const [key, value] of Object.entries(sample.values)) {
      if (!key.startsWith(metric + ":")) continue;
      const repo = key.slice(metric.length + 1).toLowerCase();
      if (!repo) continue;
      const previous = byRepo.get(repo);
      if (
        !previous ||
        at > previous.at ||
        (at === previous.at && source.serverId < previous.sourceId)
      ) {
        byRepo.set(repo, { at, value, sourceId: source.serverId });
      }
    }
  }
  const counts = [...byRepo.values()];
  return {
    value: counts.length ? counts.reduce((sum, item) => sum + item.value, 0) : undefined,
    observed: counts.length,
    expected: expectedRepositories,
  };
}

function latestOutcome(
  observations: readonly SourceObservation[],
  prefixes: readonly string[],
  day?: number,
) {
  for (const prefix of prefixes) {
    for (const { source, sample } of observations) {
      if (!sample || (day !== undefined && utcDay(observationTime(sample)) !== day)) continue;
      const key = Object.keys(sample.values)
        .sort()
        .find((id) => id === prefix || id.startsWith(prefix + ":"));
      if (key)
        return {
          key,
          value: sample.values[key]!,
          at: sample.at,
          source: source.label,
          serverId: source.serverId,
        };
    }
  }
  return undefined;
}

function observedCostToday(sources: readonly DashboardOverviewSource[], now: number) {
  let value: number | undefined;
  let observed = 0;
  const today = utcDay(now);
  // Transport status does not invalidate already authorized interval observations.
  for (const source of sources) {
    for (const sample of latestDashboardSamplesByHour(source.samples).values()) {
      const time = observationTime(sample);
      const reported = sample.values.intervalApiUsd;
      if (time > now || utcDay(time) !== today || reported === undefined) continue;
      value = (value ?? 0) + reported;
      observed++;
    }
  }
  return {
    value,
    observed,
    expected: ((Math.floor(now / DASHBOARD_HOUR_MS) % 24) + 1) * sources.length,
  };
}

export function getDashboardOverview(sources: readonly DashboardOverviewSource[], now: number) {
  const latest = sources.map((source) => ({
    source,
    sample: source.online
      ? freshObservation(getDashboardWindow(source.samples, 1).latest, now)
      : undefined,
  }));
  const observations = latest.filter(({ sample }) => sample !== undefined);
  observations.sort(
    (a, b) =>
      (b.sample ? observationTime(b.sample) : 0) - (a.sample ? observationTime(a.sample) : 0) ||
      a.source.serverId.localeCompare(b.source.serverId),
  );
  const workflow = combineDashboardSources(observations.map(({ source }) => source));
  const current = workflow.samples.at(-1);
  const currentCoverage = current && workflow.coverage.byHour.get(observationTime(current));
  const today = utcDay(now);
  const repositories = new Set<string>();
  for (const { samples } of sources) {
    for (const sample of samples) {
      for (const key of Object.keys(sample.values)) {
        const repo = FACTORY_REPOSITORY.exec(key)?.[1];
        if (repo) repositories.add(repo.toLowerCase());
      }
    }
  }
  return {
    freshEnvironments: observations.length,
    totalEnvironments: sources.length,
    workspaces: {
      value: current?.values.workspaces,
      observed: currentCoverage?.workspaces ?? 0,
      expected: sources.length,
    },
    cost: observedCostToday(sources, now),
    closures: factoryTotals(observations, repositories.size, now, "issueClosures"),
    blocked: factoryTotals(observations, repositories.size, now, "factory-blocked"),
    newsletter: latestOutcome(observations, ["newsletterCampaignDelivered"]),
    play: latestOutcome(
      observations,
      ["miraCampaignPlayers", "miraCampaignJoins", "synPlayers"],
      today,
    ),
  };
}
