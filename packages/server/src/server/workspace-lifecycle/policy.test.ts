import { describe, expect, test } from "vitest";
import type { PersistedWorkspaceRecord } from "../workspace-registry.js";
import {
  assertThreadArchiveAllowed,
  assertWorkspaceArchiveAllowed,
  SystemManagedError,
  WorkspaceFactoryManagedError,
  WorkspaceProtectedError,
} from "./policy.js";

const NOW = Date.parse("2026-12-26T12:00:00.000Z");

function workspaceRecord(
  overrides: Partial<PersistedWorkspaceRecord> = {},
): PersistedWorkspaceRecord {
  return {
    workspaceId: "wks_1",
    projectId: "prj_1",
    cwd: "/tmp/repo",
    kind: "directory",
    title: "Test workspace",
    createdAt: "2026-12-26T00:00:00.000Z",
    updatedAt: "2026-12-26T00:00:00.000Z",
    archivedAt: null,
    ...overrides,
  };
}

function agentSchedule(
  agentId: string,
  overrides: { status?: string; expiresAt?: string | null } = {},
) {
  return {
    status: overrides.status ?? "active",
    expiresAt: overrides.expiresAt ?? null,
    target: { type: "agent", agentId },
  };
}

describe("workspace lifecycle archive policy", () => {
  test("allows archiving an unscheduled thread when a sibling thread has a standing schedule", async () => {
    const workspace = workspaceRecord();
    const schedules = [agentSchedule("agent-scheduled")];

    await expect(
      assertThreadArchiveAllowed(
        {
          workspaces: { get: async () => workspace },
          schedules: { list: async () => schedules as never },
          now: () => NOW,
        },
        workspace.workspaceId,
        "agent-sibling",
      ),
    ).resolves.toBeUndefined();

    await expect(
      assertThreadArchiveAllowed(
        {
          workspaces: { get: async () => workspace },
          schedules: { list: async () => schedules as never },
          now: () => NOW,
        },
        workspace.workspaceId,
        "agent-scheduled",
      ),
    ).rejects.toThrow("Remove schedules to archive");

    await expect(
      assertWorkspaceArchiveAllowed(
        {
          workspaces: { get: async () => workspace },
          schedules: { list: async () => schedules as never },
          agents: {
            listByWorkspace: async () =>
              [
                { id: "agent-sibling", archivedAt: null },
                { id: "agent-scheduled", archivedAt: null },
              ] as never,
          },
          now: () => NOW,
        },
        workspace.workspaceId,
      ),
    ).rejects.toThrow("Remove schedules to archive");
  });

  test("combines protected and scheduled reasons for both thread and workspace archives", async () => {
    const workspace = workspaceRecord({ protected: true });
    const schedules = [agentSchedule("agent-scheduled", { status: "paused" })];

    await expect(
      assertThreadArchiveAllowed(
        {
          workspaces: { get: async () => workspace },
          schedules: { list: async () => schedules as never },
          now: () => NOW,
        },
        workspace.workspaceId,
        "agent-sibling",
      ),
    ).rejects.toThrow("Unprotect to archive");

    await expect(
      assertThreadArchiveAllowed(
        {
          workspaces: { get: async () => workspace },
          schedules: { list: async () => schedules as never },
          now: () => NOW,
        },
        workspace.workspaceId,
        "agent-scheduled",
      ),
    ).rejects.toThrow("Unprotect and remove schedules to archive");

    await expect(
      assertWorkspaceArchiveAllowed(
        {
          workspaces: { get: async () => workspace },
          schedules: { list: async () => schedules as never },
          agents: {
            listByWorkspace: async () => [{ id: "agent-scheduled", archivedAt: null }] as never,
          },
          now: () => NOW,
        },
        workspace.workspaceId,
      ),
    ).rejects.toThrow("Unprotect and remove schedules to archive");
  });

  test("re-reads workspace state after listing schedules and refuses system or Factory workspaces", async () => {
    let calls = 0;
    await expect(
      assertThreadArchiveAllowed(
        {
          workspaces: {
            get: async () => {
              calls += 1;
              return workspaceRecord({ protected: calls > 1 });
            },
          },
          schedules: { list: async () => [] },
          now: () => NOW,
        },
        "wks_1",
        "agent-1",
      ),
    ).rejects.toBeInstanceOf(WorkspaceProtectedError);

    await expect(
      assertThreadArchiveAllowed(
        {
          workspaces: {
            get: async () => workspaceRecord({ systemMembership: { role: "builds" } as never }),
          },
          schedules: { list: async () => [] },
          now: () => NOW,
        },
        "wks_1",
        "agent-1",
      ),
    ).rejects.toBeInstanceOf(SystemManagedError);

    await expect(
      assertThreadArchiveAllowed(
        {
          workspaces: {
            get: async () =>
              workspaceRecord({
                factoryMembership: {
                  installationId: "project-factory:p",
                  serverId: "s",
                  projectId: "prj_1",
                } as never,
              }),
          },
          schedules: { list: async () => [] },
          now: () => NOW,
        },
        "wks_1",
        "agent-1",
      ),
    ).rejects.toBeInstanceOf(WorkspaceFactoryManagedError);
  });

  test("allows archiving a thread whose schedule is completed or expired", async () => {
    const workspace = workspaceRecord();
    const schedules = [
      agentSchedule("agent-1", { status: "completed" }),
      agentSchedule("agent-1", { status: "active", expiresAt: "2026-12-25T00:00:00.000Z" }),
    ];

    await expect(
      assertThreadArchiveAllowed(
        {
          workspaces: { get: async () => workspace },
          schedules: { list: async () => schedules as never },
          now: () => NOW,
        },
        workspace.workspaceId,
        "agent-1",
      ),
    ).resolves.toBeUndefined();
  });
});
