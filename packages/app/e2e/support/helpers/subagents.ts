import { connectDaemonClient } from "./daemon-client-loader";
import { startIsolatedHostDaemon } from "./isolated-host-daemon";
import { seedWorkspace, type SeededWorkspace } from "./seed-client";
import { getE2EDaemonPort } from "./daemon-port";
import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { expect, type Locator, type Page } from "@playwright/test";

export interface SeededSubagentPair {
  parent: {
    id: string;
    title: string;
  };
  child: {
    id: string;
    title: string;
  };
  workspaceId: string;
}

export interface SeededCrossWorkspaceSubagentPair {
  parent: {
    id: string;
    workspaceId: string;
  };
  child: {
    id: string;
    workspaceId: string;
  };
}

export async function seedParentWithSubagent(
  workspace: Pick<SeededWorkspace, "client" | "repoPath" | "workspaceId">,
  input: { parentTitle: string; childTitle: string },
): Promise<SeededSubagentPair> {
  const parent = await workspace.client.createAgent({
    provider: "mock",
    cwd: workspace.repoPath,
    workspaceId: workspace.workspaceId,
    title: input.parentTitle,
    modeId: "load-test",
    model: "ten-second-stream",
  });
  const child = await seedSubagent(workspace, { parentId: parent.id, title: input.childTitle });

  return {
    parent: {
      id: parent.id,
      title: input.parentTitle,
    },
    child,
    workspaceId: workspace.workspaceId,
  };
}

/** Seeds an idle Paseo subagent of an existing agent in the same workspace. */
export async function seedSubagent(
  workspace: Pick<SeededWorkspace, "client" | "repoPath" | "workspaceId">,
  input: { parentId: string; title: string },
): Promise<{ id: string; title: string }> {
  const child = await workspace.client.createAgent({
    provider: "mock",
    cwd: workspace.repoPath,
    workspaceId: workspace.workspaceId,
    title: input.title,
    modeId: "load-test",
    model: "ten-second-stream",
    labels: {
      [PARENT_AGENT_ID_LABEL]: input.parentId,
    },
  });
  return { id: child.id, title: input.title };
}

export async function seedParentWithCrossWorkspaceSubagent(
  workspace: Pick<SeededWorkspace, "client" | "repoPath" | "workspaceId" | "projectId">,
  input: { parentTitle: string; childTitle: string },
): Promise<SeededCrossWorkspaceSubagentPair> {
  const parent = await workspace.client.createAgent({
    provider: "mock",
    cwd: workspace.repoPath,
    workspaceId: workspace.workspaceId,
    title: input.parentTitle,
    modeId: "load-test",
    model: "ten-second-stream",
  });
  const createdWorkspace = await workspace.client.createWorkspace({
    source: {
      kind: "directory",
      path: workspace.repoPath,
      projectId: workspace.projectId,
    },
    title: "Subagent workspace",
  });
  if (!createdWorkspace.workspace) {
    throw new Error(createdWorkspace.error ?? "Failed to create subagent workspace");
  }

  const child = await workspace.client.createAgent({
    provider: "mock",
    cwd: workspace.repoPath,
    workspaceId: createdWorkspace.workspace.id,
    title: input.childTitle,
    modeId: "load-test",
    model: "five-minute-stream",
    initialPrompt: "stay running",
    labels: {
      [PARENT_AGENT_ID_LABEL]: parent.id,
    },
  });
  await workspace.client.waitForAgentUpsert(
    child.id,
    (snapshot) => snapshot.status === "running",
    15_000,
  );

  return {
    parent: {
      id: parent.id,
      workspaceId: workspace.workspaceId,
    },
    child: {
      id: child.id,
      workspaceId: createdWorkspace.workspace.id,
    },
  };
}

/** Expand the helpers listed in a provider helper's activity, unless they already are. */
export async function openSubagentsTrack(page: Page, scope?: Locator): Promise<void> {
  // Each group's body reuses the card's test ID, so the outer card is the first match. A pane
  // scope picks that pane's own card when another copy is on screen.
  const card = (scope ?? page).getByTestId("subagents-card").filter({ visible: true }).first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  const toggles = card.getByTestId(/^subagents-group-(paseo|provider)-toggle$/);
  for (const toggle of await toggles.all()) {
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
  }
}

export async function expectManagedSubagentArchived(
  workspace: { client: Pick<SeededWorkspace["client"], "fetchAgent"> },
  childId: string,
): Promise<void> {
  await expect
    .poll(() => workspace.client.fetchAgent({ agentId: childId }), { timeout: 30_000 })
    .toMatchObject({ agent: { id: childId, archivedAt: expect.any(String) } });
}

/** A thread's row in the folder sidebar. */
export function sidebarThreadRow(page: Page, threadId: string): Locator {
  return page.getByTestId(`folder-thread-row-${threadId}`).filter({ visible: true }).first();
}

/** Folds out the threads a thread started, in the sidebar, until the given row shows. */
export async function showStartedThread(page: Page, parentId: string, row: Locator): Promise<void> {
  const parent = sidebarThreadRow(page, parentId);
  await expect(parent.getByTestId(`folder-thread-count-${parentId}`)).toBeVisible({
    timeout: 30_000,
  });
  // The arrow its mark turns into; the row's menu covers the count while the pointer is there.
  const unfold = parent.getByRole("button", { name: "Show the threads it started", exact: true });
  if ((await unfold.count()) > 0) {
    await parent.hover();
    await unfold.click();
  }
  await showFinishedThread(page, parentId, row);
}

/** Opens an unfolded thread's line of finished threads if the given row sits behind it. */
export async function showFinishedThread(
  page: Page,
  parentId: string,
  row: Locator,
): Promise<void> {
  const finished = page
    .locator(`[data-testid^="folder-finished-threads-thread:"][data-testid$=":${parentId}"]`)
    .filter({ visible: true })
    .first();
  await expect(row.or(finished).first()).toBeVisible();
  if (!(await row.isVisible())) await finished.click();
  await expect(row).toBeVisible();
}

/** The primary children come from the real agent MCP endpoint on A. */
export async function delegateFleetThroughMcp() {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StreamableHTTPClientTransport } =
    await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const { z } = await import("zod");
  type DaemonClient = import("@getpaseo/client/internal/daemon-client").DaemonClient;
  const workspace = await seedWorkspace({ repoPrefix: "fleet-mcp-" });
  const destination = await startIsolatedHostDaemon(`fleet_${crypto.randomUUID()}`, {
    config: { version: 1, daemon: { threadFolders: true } },
  });
  const a = await connectDaemonClient<DaemonClient>({ clientIdPrefix: "fleet-seed-A" });
  const b = await connectDaemonClient<DaemonClient>({
    clientIdPrefix: "fleet-observe-B",
    port: destination.port,
  });
  const serverId = a.getLastServerInfoMessage()!.serverId;
  const mcp = new Client({ name: "fleet-parent", version: "1" });
  const close = async () => {
    await mcp.close();
    await Promise.allSettled([a.close(), b.close()]);
    await destination.close();
    await workspace.cleanup();
  };
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const response = await mcp.callTool({ name, arguments: args });
    expect(response, name).not.toMatchObject({ isError: true });
    return z.record(z.string(), z.unknown()).parse(response.structuredContent);
  };
  try {
    const parent = await a.createAgent({
      provider: "mock",
      model: "e2e-fast-stream",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: "Fleet parent",
      modeId: "load-test",
    });
    const registration = await a.addHost({
      connection: `127.0.0.1:${destination.port}`,
      label: "Fleet B",
    });
    await expect
      .poll(
        async () =>
          (await a.listHosts()).hosts.find(
            (row) => row.registrationId === registration.registrationId,
          )?.status,
      )
      .toBe("online");
    await mcp.connect(
      new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${getE2EDaemonPort()}/mcp/agents?callerAgentId=${parent.id}`),
      ),
    );
    expect(await call("list_hosts")).toMatchObject({
      hosts: expect.arrayContaining([
        expect.objectContaining({ serverId: destination.serverId, label: "Fleet B" }),
      ]),
    });
    const target = await call("create_workspace", {
      serverId: destination.serverId,
      isolation: "local",
      path: workspace.repoPath,
      title: "B workspace",
    });
    expect(await call("list_workspaces", { serverId: destination.serverId })).toMatchObject({
      workspaces: expect.arrayContaining([
        expect.objectContaining({ workspaceId: target.workspaceId }),
      ]),
    });
    const createChild = async (targetServerId: string, workspaceId: string, title: string) => {
      const result = await call("create_agent", {
        serverId: targetServerId,
        workspaceId,
        title,
        provider: "mock/e2e-fast-stream",
        settings: { modeId: "load-test" },
        initialPrompt: `Finish ${title}`,
      });
      return {
        serverId: targetServerId,
        agentId: z.string().parse(result.agentId),
        workspaceId,
        title,
      };
    };
    const local = await createChild(serverId, workspace.workspaceId, "MCP child on A");
    const remote = await createChild(
      destination.serverId,
      z.string().parse(target.workspaceId),
      "MCP child on B",
    );
    // Existing SDK reservation creates unrelated equal-ID fixtures; primary children remain MCP-created.
    await b.createAgent({
      agentId: local.agentId,
      provider: "mock",
      model: "e2e-fast-stream",
      cwd: workspace.repoPath,
      workspaceId: String(target.workspaceId),
      title: "Unrelated on B",
      modeId: "load-test",
    });
    await a.createAgent({
      agentId: remote.agentId,
      provider: "mock",
      model: "e2e-fast-stream",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: "Unrelated on A",
      modeId: "load-test",
    });
    return {
      workspace,
      destination,
      parent,
      serverId,
      local,
      remote,
      a,
      b,
      close,
      async expectCompletion(child: typeof local) {
        await expect
          .poll(async () => {
            const timeline = await a.fetchAgentTimeline(parent.id, {
              direction: "tail",
              limit: 100,
            });
            return timeline.entries
              .flatMap(({ item }) =>
                item.type === "tool_call" && item.agentMessage ? [item.agentMessage] : [],
              )
              .filter(
                (message) =>
                  message.event === "finished" &&
                  message.sender.id === child.agentId &&
                  message.text.includes(`Server: ${child.serverId}`),
              ).length;
          })
          .toBe(1);
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
