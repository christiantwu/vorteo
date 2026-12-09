### Fixed

- Move the 1px selection border onto `ProfileSelectorTile`'s sibling `PressHighlight` button so button-level selection checks (`expectNewWorkspaceHost`) distinguish selected and unselected environment tiles accurately, and update `new-workspace-entry.spec.ts` to match the separated tile container and button DOM structure introduced in PR #884.

## Maintenance review

- Scope: `packages/app/src/agent-profiles/profile-selector-tile.tsx`, `packages/app/src/agent-profiles/profile-selector-tile.browser.test.tsx`, and `packages/app/e2e/browser/new-workspace-entry.spec.ts`.
- Verification: `profile-selector-tile.test.tsx` (1/1), cold-cache Chromium `profile-selector-tile.browser.test.tsx` (1/1), and full Playwright `e2e/browser/new-workspace-entry.spec.ts --project=browser` (6 passed, 0 failed, 1 fixme skipped).
