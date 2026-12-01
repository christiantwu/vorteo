import type { DashboardSample } from "@getpaseo/protocol/messages";
import { DASHBOARD_HOUR_MS, latestDashboardSamplesByHour } from "./history";

const DAY_MS = 24 * DASHBOARD_HOUR_MS;

export const DASHBOARD_RANGES = ["1", "7", "30", "90", "all"] as const;
export type DashboardRange = (typeof DASHBOARD_RANGES)[number];
export const DASHBOARD_RANGE_LABELS: Record<DashboardRange, string> = {
  "1": "24 h",
  "7": "7 d",
  "30": "30 d",
  "90": "90 d",
  all: "All",
};

export const VORTEO_PROJECT = "Vorteo System";
export const MIRA_PROJECT = "Mira";
export const NEWSLETTER_PROJECT = "Terran Almanac";
const OTHER_PROJECT = "Other metrics";

// Repository projects that are better known by another name.
const REPOSITORY_ALIASES: Record<string, string> = {
  "terran-labs/syn3h": MIRA_PROJECT,
  "terran-labs/vorteo": VORTEO_PROJECT,
};
const INSTALLATION_KEYS = new Set([
  "workspaces",
  "projects",
  "projectRegistrations",
  "tokens",
  "apiUsd",
  "intervalTokens",
  "intervalApiUsd",
  "reporting",
  "threads",
]);
const REPOSITORY_KEY = /^[A-Za-z-]+:([^/:\s]+\/[^/:\s]+)$/;

function isNewsletterKey(key: string) {
  return key === "subscribers" || key.startsWith("newsletter");
}

/** Names the project a collected dashboard metric belongs to. */
export function dashboardMetricProject(key: string): string {
  if (INSTALLATION_KEYS.has(key)) return VORTEO_PROJECT;
  if (key.startsWith("syn") || key.startsWith("mira")) return MIRA_PROJECT;
  if (isNewsletterKey(key)) return NEWSLETTER_PROJECT;
  const repository = REPOSITORY_KEY.exec(key)?.[1];
  if (repository) {
    return REPOSITORY_ALIASES[repository.toLowerCase()] ?? repository.split("/")[1]!;
  }
  return OTHER_PROJECT;
}

function primaryMetric(project: string, keys: readonly string[]) {
  const preferred: Record<string, (key: string) => boolean> = {
    [MIRA_PROJECT]: (key) => key === "synPlayers",
    [NEWSLETTER_PROJECT]: (key) => key === "newsletterEligible" || key === "subscribers",
    [VORTEO_PROJECT]: (key) => key === "workspaces",
  };
  const match = preferred[project] ?? ((key: string) => key.startsWith("releases:"));
  return keys.find(match) ?? keys[0];
}

export interface DashboardProjectGroup {
  name: string;
  /** Undefined only for a project shown from non-metric data, such as the newsletter portfolio. */
  primary: string | undefined;
  keys: string[];
}

/**
 * Regroups collected metric keys by project. The primary key comes first; other keys keep their
 * order. Projects are sorted by name and a project without metrics is absent unless listed in
 * `include`.
 */
export function groupDashboardMetrics(
  keys: readonly string[],
  include: readonly string[] = [],
): DashboardProjectGroup[] {
  const byProject = new Map<string, string[]>(include.map((name) => [name, []]));
  for (const key of keys) {
    const project = dashboardMetricProject(key);
    const list = byProject.get(project) ?? [];
    list.push(key);
    byProject.set(project, list);
  }
  return [...byProject]
    .map(([name, list]) => {
      const primary = primaryMetric(name, list);
      return {
        name,
        primary,
        keys: primary ? [primary, ...list.filter((k) => k !== primary)] : [],
      };
    })
    .sort((left, right) => left.name.localeCompare(right.name));
}

/** Days covered by a range. "All" spans every saved sample. */
export function dashboardRangeDays(range: DashboardRange, samples: readonly DashboardSample[]) {
  if (range !== "all") return Number(range);
  const times = samples.map((sample) => Date.parse(sample.at));
  if (times.length === 0) return 1;
  return Math.max(1, Math.ceil((Math.max(...times) - Math.min(...times) + 1) / DAY_MS));
}

/**
 * apiUsd sums every recorded thread's latest reported cost, so it is a lifetime total. A range
 * shows the sum of hourly intervalApiUsd observations inside the window instead.
 */
export function dashboardCost(
  samples: readonly DashboardSample[],
  range: DashboardRange,
  now: number,
): { value: number | undefined; label: string } {
  const hours = latestDashboardSamplesByHour(samples);
  if (range === "all") {
    const latest = hours.get(Math.max(...hours.keys()));
    return {
      value: latest?.values.apiUsd,
      label: "Modeled API-equivalent cost, all recorded threads",
    };
  }
  const since = now - Number(range) * DAY_MS;
  let value: number | undefined;
  for (const sample of hours.values()) {
    const at = Date.parse(sample.at);
    const reported = sample.values.intervalApiUsd;
    if (reported === undefined || at <= since || at > now) continue;
    value = (value ?? 0) + reported;
  }
  return {
    value,
    label: "Modeled API-equivalent cost, last " + DASHBOARD_RANGE_LABELS[range],
  };
}
