### Maintenance

- Managing sharing now needs the owner's app signed in with the Host's password, so a Host with no password cannot manage sharing. Sharing is still off by default.

## Maintenance review

Scope: `packages/server/src/server/session.ts` and its test, a comment in `sharing/sharing-runtime.ts` and one paragraph in `docs/sharing.md`. The build role noted that the graph run rule also admits an app-type client on a passwordless daemon over a local connection, where the client reports its own type. Sharing management now uses the strict owner-app rule worktree storage uses. The existing test gains one case. Not verified: this installation's app against the rule, and a real daemon with sharing on. The "Sharing with other people" inventory entry was reviewed and stays accurate. README unchanged.
