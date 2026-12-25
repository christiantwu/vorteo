import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "../support/fixtures";
import { expectComposerVisible } from "../support/helpers/composer";
import { expectCompactSidebarOpen } from "../support/helpers/usage-sidebar-item";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import {
  closeMobileAgentSidebar,
  openMobileAgentSidebar,
  selectSidebarStatusGrouping,
} from "../support/helpers/sidebar";
import { seedSubagent, showFinishedThread, sidebarThreadRow } from "../support/helpers/subagents";
import {
  closeSheet,
  expectOpenTabCount,
  expectDeclinedDiscardPrompt,
  expectSheetCoversPage,
  replaceSheetFileText,
  sheet,
  sheetHeader,
} from "../support/helpers/sheet";

// The folder sidebar lists the threads a thread started; test hosts turn it off by default.
test.use({ e2eDaemonConfig: { version: 1, daemon: { threadFolders: true } } });

const FILE_LINK = "linked.ts:3";

function promptMentioning(target: string): string {
  return [
    "Generate a title and a git branch name for a coding agent from the user prompt and attachments.",
    "Return JSON only with fields 'title' and 'branch'.",
    "",
    "<user-prompt>",
    `Open \`${target}\` now`,
    "</user-prompt>",
  ].join("\n");
}

test("compact opens files in a sheet and started threads from the sidebar", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const workspace = await seedMockAgentWorkspace({
    repoPrefix: "compact-workspace-sheet-",
    title: "Sheet parent",
    initialPrompt: promptMentioning(FILE_LINK),
  });
  try {
    const gate = await installDaemonWebSocketGate(page);
    const linkedPath = path.join(workspace.cwd, "linked.ts");
    await writeFile(linkedPath, "one\ntwo\nthree\n", "utf8");
    const child = await seedSubagent(
      { client: workspace.client, repoPath: workspace.cwd, workspaceId: workspace.workspaceId },
      { parentId: workspace.agentId, title: "Sheet child" },
    );
    await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId: workspace.agentId });
    await expectOpenTabCount(page, 1);

    await test.step("a chat file link opens the file in a sheet", async () => {
      const fileLink = page.getByText(FILE_LINK, { exact: true });
      await expect(fileLink).toBeVisible({ timeout: 15_000 });
      await fileLink.click();

      const fileSheet = sheet(page, "linked.ts");
      await expect(fileSheet).toBeVisible();
      await expect(fileSheet.getByText("three")).toBeVisible();
      await expectSheetCoversPage(page, "linked.ts");
      await expect(
        sheetHeader(page, "linked.ts").getByRole("button", { name: "Open as tab" }),
      ).toHaveCount(0);
      await expectOpenTabCount(page, 1);
      await closeSheet(page, "linked.ts");
    });

    await test.step("a sheet with unsaved edits closes only through the guarded close", async () => {
      await page.getByText(FILE_LINK, { exact: true }).click();
      const fileSheet = sheet(page, "linked.ts");
      await expect(fileSheet).toBeVisible();
      // Hold the autosave so the edit stays unsaved.
      gate.holdNextClientRequest("fs.file.write.request");
      await replaceSheetFileText(page, "linked.ts", "edited in the sheet");
      await gate.waitForHeldClientRequest();

      await expectDeclinedDiscardPrompt(page, () =>
        sheetHeader(page, "linked.ts").getByRole("button", { name: "Close" }).click(),
      );
      await expect(fileSheet.locator(".cm-content")).toHaveText("edited in the sheet");

      gate.releaseHeldClientRequest();
      await expect.poll(() => readFile(linkedPath, "utf8")).toBe("edited in the sheet");
      await closeSheet(page, "linked.ts");
    });

    await test.step("the line for the threads it started opens the sidebar at them", async () => {
      // Active lists no started threads, so the tap has to bring the folder list back.
      await openMobileAgentSidebar(page);
      await selectSidebarStatusGrouping(page);
      await closeMobileAgentSidebar(page);
      await page.getByTestId("threads-strip").filter({ visible: true }).click();
      await expectCompactSidebarOpen(page);
      const row = sidebarThreadRow(page, child.id);
      await showFinishedThread(page, workspace.agentId, row);
      await expect(row).toBeInViewport();
      await row.click();
      await expect(page.getByText(child.title, { exact: true }).first()).toBeVisible();
      await expectComposerVisible(page);
    });
  } finally {
    await workspace.cleanup();
  }
});
