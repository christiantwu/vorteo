import React, { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { PortalProvider } from "@gorhom/portal";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { SIDEBAR_ROW_INSET } from "@/components/sidebar/indent";
import { SidebarWidthContext } from "@/components/sidebar/sidebar-width";
import { FolderMenu } from "@/folders-view/dialogs/folder-menu";
import type { FolderSidebarActions } from "@/folders-view/model/actions";
import { SidebarFocusBreadcrumb } from "./breadcrumb";
import { SidebarFocusProvider } from "./context";

vi.mock("expo-router", () => {
  const router = { push: () => undefined, replace: () => undefined, back: () => undefined };
  return {
    router,
    useRouter: () => router,
    usePathname: () => "/",
    useLocalSearchParams: () => ({}),
    useGlobalSearchParams: () => ({}),
  };
});

beforeEach(() => vi.stubGlobal("React", React));

const mounted: { root: Root; container: HTMLDivElement }[] = [];

function mount(node: ReactElement): HTMLDivElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(node));
  mounted.push({ root, container });
  return container;
}

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
});

const noop = () => {};
const actions = {
  setFolderCollapsed: noop,
  setFolderPinned: () => true,
  setFolderPlace: () => true,
  removeFolder: () => true,
} as unknown as FolderSidebarActions;
const folder = { id: "redwood", name: "Redwood Homes", parentId: null, createdAt: "" };
const focusValue = { focus: { kind: "folder" as const, folderId: "redwood" }, focusOn: noop };
const narrowBox = { width: 220 } as const;
const trail = [
  { key: "all", label: "Top", target: null },
  {
    key: "redwood",
    label: "Redwood Homes Custom Cabinetry",
    target: { kind: "folder" as const, folderId: "redwood" },
  },
];
const requested: unknown[] = [];
const handleNew = (req: unknown) => {
  requested.push(req);
};
const menuActions = (
  <FolderMenu
    folder={folder}
    pinned={false}
    hasPlace={false}
    hasChildren
    collapsed={false}
    actions={actions}
    onRequest={noop}
    onNew={handleNew}
    includeNewThread
  />
);

it("keeps the breadcrumb single-row, unindented at the Home/Top icon, with only a single ⋮ menu holding New thread", async () => {
  await page.viewport(360, 780);
  requested.length = 0;
  const container = mount(
    <QueryClientProvider client={new QueryClient()}>
      <PortalProvider>
        <SidebarWidthContext.Provider value={220}>
          <SidebarFocusProvider value={focusValue}>
            <div style={narrowBox} data-testid="narrow-sidebar">
              <SidebarFocusBreadcrumb trail={trail} actions={menuActions} />
            </div>
          </SidebarFocusProvider>
        </SidebarWidthContext.Provider>
      </PortalProvider>
    </QueryClientProvider>,
  );

  const sidebarRect = container
    .querySelector('[data-testid="narrow-sidebar"]')!
    .getBoundingClientRect();
  const breadcrumb = container.querySelector('[data-testid="sidebar-focus-breadcrumb"]')!;
  const breadcrumbRect = breadcrumb.getBoundingClientRect();
  const rootCrumbRect = container
    .querySelector('[data-testid="sidebar-focus-crumb-all"]')!
    .getBoundingClientRect();
  const currentRect = container
    .querySelector('[data-testid="sidebar-focus-current"]')!
    .getBoundingClientRect();

  // Home/Top breadcrumb sits flush at level 0 (never indented beyond SIDEBAR_ROW_INSET).
  expect(Math.round(breadcrumbRect.left - sidebarRect.left)).toBe(0);
  expect(Math.round(rootCrumbRect.left - breadcrumbRect.left)).toBeLessThanOrEqual(
    SIDEBAR_ROW_INSET + 2,
  );

  // Stays strictly on one row even at 220px phone width with a long folder title.
  expect(
    Math.abs(
      rootCrumbRect.top + rootCrumbRect.height / 2 - (currentRect.top + currentRect.height / 2),
    ),
  ).toBeLessThanOrEqual(4);
  expect(breadcrumbRect.height).toBeLessThanOrEqual(52);

  // Only a single ⋮ button sits on the right (no standalone persistent + button).
  expect(container.querySelector('[data-testid="sidebar-focus-persistent-actions"]')).toBeNull();
  const actionButtons = container.querySelectorAll(
    '[data-testid="sidebar-focus-actions"] [role="button"]',
  );
  expect(actionButtons.length).toBe(1);
});

it("keeps only the single ⋮ menu on desktop too and includes New thread inside it", async () => {
  await page.viewport(1280, 800);
  requested.length = 0;
  const container = mount(
    <QueryClientProvider client={new QueryClient()}>
      <PortalProvider>
        <SidebarWidthContext.Provider value={220}>
          <SidebarFocusProvider value={focusValue}>
            <div style={narrowBox} data-testid="narrow-sidebar">
              <SidebarFocusBreadcrumb trail={trail} actions={menuActions} />
            </div>
          </SidebarFocusProvider>
        </SidebarWidthContext.Provider>
      </PortalProvider>
    </QueryClientProvider>,
  );

  expect(container.querySelector('[data-testid="sidebar-focus-persistent-actions"]')).toBeNull();
  const actionButtons = container.querySelectorAll(
    '[data-testid="sidebar-focus-actions"] [role="button"]',
  );
  expect(actionButtons.length).toBe(1);

  await userEvent.click(page.getByTestId("folder-sidebar-menu-redwood"));
  await vi.waitFor(() => {
    expect(
      document.querySelector('[data-testid="folder-sidebar-menu-redwood-new-thread"]'),
    ).not.toBeNull();
  });
});
