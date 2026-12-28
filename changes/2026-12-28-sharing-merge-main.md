### Maintenance

- Brought the sharing branch up to date with `main`. Every daemon message added since is refused for guests. Sharing is still off by default.

## Maintenance review

Scope: a merge of `origin/main` into `feat/sharing-ui`. Conflicts in `packages/app/src/screens/settings-screen.tsx`, `packages/app/src/settings-catalog/catalog.ts` and `packages/server/src/server/bootstrap.ts` were resolved keeping both sides, without the project screens setting `main` removed. `packages/server/src/server/sharing/person-operations.ts` classifies the 17 requests and 21 responses and events `main` added as refused for a guest, and drops the removed `agent.launch.check` pair; none of the new handlers was read for guest use. The guest timeline reader in `session.ts` passes `main`'s new `polling` argument through. Typecheck, lint and the focused sharing, authorization, session and settings catalog tests pass on the merged tree. Not verified: a real daemon with sharing on. The "Sharing with other people" inventory entry was reviewed and stays accurate. README unchanged.
