import { expect, test } from "../support/fixtures";
import { expectWorkspaceTabVisible } from "../support/helpers/archive-tab";
import { expectAgentTabActive } from "../support/helpers/launcher";
import { openAgentRoute } from "../support/helpers/mock-agent";
import { seedWorkspace, type SeededWorkspace } from "../support/helpers/seed-client";
import {
  seedParentWithSubagent,
  showStartedThread,
  sidebarThreadRow,
} from "../support/helpers/subagents";

// The folder sidebar lists the threads a thread started; test hosts turn it off by default.
test.use({ e2eDaemonConfig: { version: 1, daemon: { threadFolders: true } } });

test.describe("Subagent detach", () => {
  let workspace: SeededWorkspace;

  test.beforeAll(async () => {
    workspace = await seedWorkspace({ repoPrefix: "subagent-detach-" });
  });

  test.afterAll(async () => {
    await workspace?.cleanup();
  });

  test("detaching a subagent focuses it as a workspace tab", async ({ page }) => {
    const { parent, child, workspaceId } = await seedParentWithSubagent(workspace, {
      parentTitle: "Detach parent",
      childTitle: "Detached child",
    });

    await openAgentRoute(page, { workspaceId, agentId: parent.id });
    const row = sidebarThreadRow(page, child.id);
    await showStartedThread(page, parent.id, row);
    await row.hover();
    const menu = `folder-sidebar-thread-menu-${child.id}`;
    await page.getByTestId(menu).filter({ visible: true }).first().click();
    page.once("dialog", (dialog) => {
      expect(dialog.message()).toContain("Detach subagent?");
      void dialog.accept();
    });
    await page.getByTestId(`${menu}-detach`).click();

    // Nothing is left under the parent, so its count goes.
    await expect(page.getByTestId(`folder-thread-count-toggle-${parent.id}`)).toHaveCount(0);
    await expectWorkspaceTabVisible(page, child.id);
    await expectAgentTabActive(page, child.id);
  });
});
