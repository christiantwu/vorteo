### Changed

- Added a smooth 180 ms opacity fade-in and fade-out for the scrolled Scroll to top and Questions buttons in the sidebar top toolbar instead of snapping them in instantly, while continuing to drop them cleanly when space runs out.
- Merged the focus breadcrumb directly into the `Threads` heading on standard themes (`Threads > Ancestor > Focused`), removing the separate `Top` breadcrumb row and allowing `Active / All` to wrap to the end of the trail across up to two lines.
- Hover-revealed the focused folder's `⋮` menu at the right edge of the merged `Threads` heading on desktop with `TrailingActionScrim` fading out the right edge of the `All` button, and placed `⋮` immediately to the left of `Active / All` on touch so `Active / All` stays anchored at the right edge with clean tap targets.

## Maintenance review

Checked all mounts of `SidebarFocusBreadcrumb` (`FolderSidebarList`, `FolderActiveFocusScope`, `FolderActiveFocusScopeForDemo`, `SidebarWorkspaceList`) and `ThreadSectionHeading` (desktop inline, mobile inline, and mobile sticky), plus `e2e/browser/demo-workspace.spec.ts` selectors (`sidebar-focus-breadcrumb`, `sidebar-focus-crumb-all`, `sidebar-focus-current`). Updated `docs/vorteo-customizations.md`, `packages/app/vitest.config.ts` (`use-sync-external-store/shim/with-selector`), and Chromium browser tests covering toolbar fade-in, desktop merged breadcrumb hover scrim, and touch left-of-toggle `⋮` placement.
