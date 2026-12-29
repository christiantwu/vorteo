### Changed

- Add consistent 14px leading icons across sidebar row action menus and submenus (folder, project, workspace, factory, new button, and display preferences).
- Remove the second-layer sticky shortcut bar and keep Search, Scroll to top, and Questions in the first-layer top sidebar toolbar when scrolled, dropping New, Questions, then Scroll to top when narrow.
- Keep the focused sidebar breadcrumb strictly single-row on narrow phone widths with its Home/Top icon unindented at level 0, and move New thread (+) inside the single trailing ⋮ menu.

## Maintenance review

Reviewed `folder-menu.tsx`, `new-button.tsx`, `sidebar-workspace-list.tsx`, `factory-project-actions.tsx`, `sidebar-workspace-menu.tsx`, `factory-section.tsx`, `factory-card-runners.tsx`, `workspace-labels/picker.tsx`, `display-preferences/menu.tsx`, `thread-order-toggle.tsx`, `left-sidebar.tsx`, `list-reach.ts`, `sidebar-toolbar-fit.ts`, `row-position.ts`, `sidebar-focus/breadcrumb.tsx`, `folders-view/list/drawn-rows.ts`, `folders-view/list/folder-sidebar-controls.tsx`, `folders-view/list/folder-sidebar-list.tsx`, `sidebar-folders/folder-row.tsx`, `test-stubs/lucide-react-native.ts`, and `docs/vorteo-customizations.md`. Removed unused `sticky-shortcuts*` files and verified formatting, linting, typecheck, and Chromium browser tests (including 170/200/260px scrolled toolbar fit and narrow phone breadcrumb geometry).
