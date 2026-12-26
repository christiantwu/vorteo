### Maintenance

- Repair five test assertions in `workspace-archive-record-scoped.e2e.test.ts`: ignore `node_modules/` in the two concurrent-writer residual-worktree tests so they exercise half-removed directory retry instead of tripping the untracked-file safety check, and expect `~`-shortened paths in the three CLI listing tests when the temp directory lives under `$HOME`.

## Maintenance review

Test-only repair in `packages/server/src/server/workspace-archive-record-scoped.e2e.test.ts`; server archive behavior, wire schemas, README overview and onboarding are unchanged.
