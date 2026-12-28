### Features

- Add a manual Storage page under Settings -> Host & Updates (`system.storage`), gated on `features.worktreeStorage` and restricted to the owner's own app, so the owner can run the Host's storage report on demand (fast or with disk sizes) and explicitly select and confirm which merged, clean Vorteo worktrees to delete. Automatic background worktree removal (`daemon.removeMergedWorktrees.enabled`) remains off by default.

## Maintenance review

- Scope: new additive protocol module `packages/protocol/src/worktree-storage.ts` and `features.worktreeStorage` (`COMPAT(worktreeStorage)`), `WorktreeStorageSession` and on-demand `report` / `removeSelected` methods on `openMergedWorktrees` reusing the existing double-checked set-aside removal pipeline and workspace lifecycle locks, client RPC helpers in `packages/client/src/daemon-client.ts`, and the Settings -> Host & Updates -> Storage pane (`storage-cleanup-model.ts`, `storage-cleanup-section.tsx`, `catalog.ts`, `settings-screen.tsx`). Protected boundaries (`merge-gate.ts`, `runs/daemon/open.ts`, and `bootstrap.ts` action refusals) remain untouched.
- Compatibility & rollback: additive capability-gated RPCs only; older daemons omit `features.worktreeStorage` and the app shows a clean unsupported note. No stored-data schema changes.
- Evidence: real-Git manual storage report & removal tests (`worktree-storage-manual.test.ts`), pure UI model tests (`storage-cleanup-model.test.ts`), settings catalog tests (`catalog.test.ts`), protocol validation tests, `oxfmt`, `oxlint`, full workspace `typecheck`, and Gitleaks.
