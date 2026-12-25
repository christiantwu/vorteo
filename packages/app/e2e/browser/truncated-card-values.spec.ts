import { expect, test } from "../support/fixtures";
import { seedMockAgentWorkspace, openAgentRoute } from "../support/helpers/mock-agent";
import { connectDaemonClient } from "../support/helpers/daemon-client-loader";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";

test("truncated card values reveal non-interactive details without changing row actions", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1900, height: 1100 });
  const agent = await seedMockAgentWorkspace({
    repoPrefix: "truncated-values-",
    title: "Tooltip checks",
  });
  const client = await connectDaemonClient<DaemonClient>({ clientIdPrefix: "truncated-values" });
  const title =
    "A complete task title with enough detail to be truncated in the narrow supporting card";
  const message =
    "A queued message with important instructions that must remain readable even when the row truncates its contents. ".repeat(
      3,
    );
  try {
    await client.mutateAgentChecklist(agent.agentId, {
      operation: "create",
      id: "long",
      text: title,
      description: "Relevant task context remains available here.",
    });
    await client.mutateAgentChecklist(agent.agentId, {
      operation: "create",
      id: "short",
      text: "Short task",
    });
    await client.mutateMessageQueue(agent.agentId, {
      kind: "pause",
      paused: true,
      expectedRevision: 0,
      operationId: "pause",
    });
    await client.mutateMessageQueue(agent.agentId, {
      kind: "enqueue",
      operationId: "enqueue",
      messageId: "long-message",
      text: message,
      attachments: [],
    });
    await openAgentRoute(page, agent);
    const explorer = page.getByTestId("workspace-explorer-toggle").filter({ visible: true });
    if ((await explorer.getAttribute("aria-expanded")) === "false") await explorer.click();
    const tooltip = page.getByRole("tooltip");
    const task = page.getByTestId("checklist-row-long").getByText(title, { exact: true });
    await task.hover();
    await expect(tooltip).toContainText(title);
    await expect(tooltip).toContainText("Relevant task context");
    expect(await tooltip.evaluate((node) => getComputedStyle(node).pointerEvents)).toBe("none");
    await page.mouse.move(700, 20);
    await expect(tooltip).toBeHidden();
    await page.getByTestId("checklist-row-short").getByText("Short task", { exact: true }).hover();
    await page.waitForTimeout(350);
    await expect(tooltip).toBeHidden();
    await page.getByText(message, { exact: true }).hover();
    await expect(tooltip).toContainText(message.trim());
    await page.mouse.move(700, 20);
    await page.setViewportSize({ width: 390, height: 900 });
    await openAgentRoute(page, agent);
    const mobileTask = page.getByTestId("checklist-row-long");
    await mobileTask.scrollIntoViewIfNeeded();
    await mobileTask.getByText(title, { exact: true }).click();
    await expect(tooltip).toBeHidden();
    await page.getByTestId("checklist-edit-mode").filter({ visible: true }).click();
    await mobileTask.getByRole("button", { name: `Details for ${title}`, exact: true }).click();
    await expect(page.getByText("Task details", { exact: true })).toBeVisible();
  } finally {
    await client.close();
    await agent.cleanup();
  }
});
