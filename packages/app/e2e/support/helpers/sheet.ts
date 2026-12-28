import { expect, type Locator, type Page } from "@playwright/test";

/** A sheet tab's body, named after the tab it shows. */
export function sheet(page: Page, label: string): Locator {
  return page.getByRole("dialog", { name: label });
}

/** A sheet tab's header carries its title, Close and optional Open as tab glyph. */
export function sheetHeader(page: Page, label: string): Locator {
  return page.getByTestId("sheet-tab-header").filter({ hasText: label });
}

/** Beside a drawer, above its top edge: where a tap would dismiss one. */
const BESIDE_DRAWER = { x: 10, y: 10 };

/** The sheet covers the page behind it: the tap that dismisses a drawer lands on this sheet. */
export async function expectSheetCoversPage(page: Page, label: string): Promise<void> {
  await expect
    .poll(() =>
      sheetHeader(page, label).evaluate(
        (header, point) => header.contains(document.elementFromPoint(point.x, point.y)),
        BESIDE_DRAWER,
      ),
    )
    .toBe(true);
}

export async function expectOpenTabCount(page: Page, count: number): Promise<void> {
  const trigger = page
    .getByTestId("workspace-header-menu-trigger")
    .filter({ visible: true })
    .first();
  await expect(trigger).toBeVisible();
  await trigger.click();
  const rows = page.locator('[data-testid^="workspace-header-tab-item-"]');
  await expect(rows).toHaveCount(count);
  await page
    .getByRole("button", { name: "Bottom sheet backdrop" })
    .first()
    .click({ position: { x: 12, y: 12 } });
  await expect(rows).toHaveCount(0);
}

export async function closeSheet(page: Page, label: string): Promise<void> {
  await sheetHeader(page, label).getByRole("button", { name: "Close" }).click();
  await expect(sheet(page, label)).toHaveCount(0);
}

export async function replaceSheetFileText(
  page: Page,
  label: string,
  content: string,
): Promise<void> {
  const editor = sheet(page, label).getByTestId("file-source-editor").locator(".cm-content");
  await editor.click();
  await editor.press("ControlOrMeta+A");
  await editor.pressSequentially(content);
}

/** Runs a close that hits the unsaved-changes guard, and declines the discard. */
export async function expectDeclinedDiscardPrompt(
  page: Page,
  close: () => Promise<void>,
): Promise<void> {
  const prompt = page.waitForEvent("dialog").then(async (dialog) => {
    const message = dialog.message();
    await dialog.dismiss();
    return message;
  });
  await close();
  expect(await prompt).toContain("discard the draft");
}
