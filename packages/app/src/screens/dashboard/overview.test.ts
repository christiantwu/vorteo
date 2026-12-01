import { expect, test } from "vitest";
import type { DashboardSample } from "@getpaseo/protocol/messages";
import { getDashboardOverview } from "./overview";
import {
  dashboardScope,
  effectiveDashboardScopeSelection,
  scopedDashboardHistoryKey,
  UNSCOPED_DASHBOARD,
} from "./scope";

function observation(at: string, values: DashboardSample["values"]): DashboardSample {
  return { at, values, unavailable: [] };
}

test("headlines use fresh observations, deduplicate repositories, and keep missing data partial", () => {
  const now = Date.parse("2026-12-02T00:45:00.000Z");
  const overview = getDashboardOverview(
    [
      {
        serverId: "host",
        label: "Host",
        online: true,
        samples: [
          observation("2026-12-02T00:19:00.000Z", {
            workspaces: 3,
            intervalApiUsd: 0,
            "issueClosures:Org/Repo": 2,
            "factory-blocked:Org/Repo": 3,
            "newsletterCampaignDelivered:42": 25,
            "miraCampaignPlayers:mira-launch": 0,
          }),
        ],
      },
      {
        serverId: "dev",
        label: "Dev",
        online: true,
        samples: [
          observation("2026-12-02T00:20:00.000Z", {
            workspaces: 4,
            "issueClosures:org/repo": 5,
            "factory-blocked:org/repo": 0,
          }),
        ],
      },
      {
        serverId: "late",
        label: "Late",
        online: true,
        samples: [
          observation("2026-12-01T23:59:00.000Z", {
            "issueClosures:org/late": 12,
            "factory-blocked:org/late": 1,
          }),
        ],
      },
      {
        serverId: "stale",
        label: "Stale",
        online: true,
        samples: [
          observation("2026-12-01T22:00:00.000Z", {
            workspaces: 60,
            "issueClosures:org/stale": 10,
            "factory-blocked:org/stale": 80,
          }),
        ],
      },
      {
        serverId: "offline",
        label: "Offline",
        online: false,
        samples: [observation("2026-12-02T00:30:00.000Z", { "issueClosures:org/repo": 300 })],
      },
    ],
    now,
  );
  expect(overview.workspaces).toEqual({ value: 7, observed: 2, expected: 5 });
  expect(overview.cost).toEqual({ value: 0, observed: 1, expected: 5 });
  expect(overview.closures).toEqual({ value: 5, observed: 1, expected: 3 });
  expect(overview.blocked).toEqual({ value: 1, observed: 2, expected: 3 });
  expect(overview.freshEnvironments).toBe(3);
  expect(overview.newsletter).toMatchObject({ value: 25, source: "Host" });
  expect(overview.play).toMatchObject({ value: 0, source: "Host" });
});

test("scope cache stays isolated by host, authorization, kind, ID and time range", () => {
  const host = { serverId: "host", authorizationGeneration: 1, connectionEpoch: 2 };
  const workspace = dashboardScope("same", null);
  const thread = dashboardScope("same", "same");
  expect(dashboardScope(null, null)).toBeNull();
  expect(scopedDashboardHistoryKey(host, thread, 168)).toEqual([
    "dashboard-history",
    "host",
    1,
    2,
    "scope",
    "thread",
    "same",
    168,
  ]);
  expect(scopedDashboardHistoryKey(host, workspace, 168)).not.toEqual(
    scopedDashboardHistoryKey(host, thread, 168),
  );
  expect(scopedDashboardHistoryKey({ ...host, serverId: "dev" }, workspace, 168)).not.toEqual(
    scopedDashboardHistoryKey(host, workspace, 168),
  );
});

test("daily modeled cost retains authorized morning observations after transport loss", () => {
  const now = Date.parse("2026-12-02T12:30:00.000Z");
  const overview = getDashboardOverview(
    [
      {
        serverId: "host",
        label: "Host",
        online: true,
        samples: [observation("2026-12-02T12:05:00.000Z", { workspaces: 2, intervalApiUsd: 1 })],
      },
      {
        serverId: "dev",
        label: "Dev",
        online: false,
        samples: [
          observation("2026-12-01T23:05:00.000Z", { intervalApiUsd: 100 }),
          observation("2026-12-02T08:05:00.000Z", { intervalApiUsd: 3 }),
          observation("2026-12-02T08:27:00.000Z", { intervalApiUsd: 4 }),
          observation("2026-12-02T09:05:00.000Z", { workspaces: 10, intervalApiUsd: 0 }),
        ],
      },
      { serverId: "denied", label: "Denied", online: false, samples: [] },
    ],
    now,
  );
  expect(overview.cost).toEqual({ value: 5, observed: 3, expected: 39 });
  expect(overview.workspaces).toEqual({ value: 2, observed: 1, expected: 3 });
});

test("detached workspace and thread selections never reach the online scope key", () => {
  const selection = { workspaceId: "alpha", thread: { id: "thread-1", workspaceId: "alpha" } };
  const workspaces = new Map([
    ["alpha", { archivingAt: null }],
    ["beta", { archivingAt: null }],
  ]);
  const ready = { workspaces, hasHydratedWorkspaces: true, hasHydratedAgents: true };
  const original = { ...ready, agents: new Map([["thread-1", { workspaceId: "alpha" }]]) };
  expect(effectiveDashboardScopeSelection(selection, original, true)).toBe(selection);
  expect(effectiveDashboardScopeSelection(selection, undefined, false)).toBe(selection);
  expect(effectiveDashboardScopeSelection(selection, undefined, true)).toBe(UNSCOPED_DASHBOARD);

  const moved = { ...ready, agents: new Map([["thread-1", { workspaceId: "beta" }]]) };
  const archived = {
    ...ready,
    agents: new Map([["thread-1", { workspaceId: "alpha", archivedAt: new Date(0) }]]),
  };
  for (const changed of [moved, archived, { ...ready, agents: new Map() }]) {
    expect(effectiveDashboardScopeSelection(selection, changed, true)).toEqual({
      workspaceId: "alpha",
      thread: null,
    });
  }
  const deleted = { ...original, workspaces: new Map() };
  expect(effectiveDashboardScopeSelection(selection, deleted, true)).toBe(UNSCOPED_DASHBOARD);
  const archiving = { ...original, workspaces: new Map([["alpha", { archivingAt: "now" }]]) };
  expect(effectiveDashboardScopeSelection(selection, archiving, true)).toBe(UNSCOPED_DASHBOARD);
});
