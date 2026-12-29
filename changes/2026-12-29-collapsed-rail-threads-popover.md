### Changed

- Simplified the collapsed vertical sidebar rail by replacing individual folder and project icons with a single Threads icon that opens an anchored floating popover showing the full Threads list, matching the Pinned rail switcher.
- Removed status circles from the Live previews, Graphs/Factories, and Pinned icons in the collapsed sidebar rail so running previews and background factories no longer add visual noise.

## Maintenance review

Scope: UI-only changes in `packages/app` (`rail-threads-popover.tsx`, `rail-top-icons.tsx`, `compact-project-rail.tsx`, `folder-rail.tsx`, `folder-sidebar-mount.tsx`, `folder-rail-preview.tsx`), removal of now-unused `project-rail-preview.tsx`, `project-rail-list.tsx`, `project-rail-preview.test.tsx`, and `FolderRailPreview` (keeping `FolderPreviewProvider` and `FolderRowHoverCard` for expanded-sidebar folder previews), updated browser and Playwright E2E tests (`demo-workspace.spec.ts`), and updated `docs/vorteo-customizations.md` ("Folder previews" and "Folder sidebar rail"). No daemon, protocol, stored data, or capability flag changes.
