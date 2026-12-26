### Maintenance

- Repair five test assertions in `workspace-archive-record-scoped.e2e.test.ts`: ignore `node_modules/` in the background-setup and residual-worktree archive tests so `node_modules/` counts as rebuildable instead of tripping the untracked-file safety check, and expect `~`-shortened paths in the three CLI listing tests when the temp directory lives under `HOME`.

## Maintenance review

Test-only repair in `packages/server/src/server/workspace-archive-record-scoped.e2e.test.ts`; server archive behavior, wire schemas, README overview and onboarding are unchanged.
