### Maintenance

- Tightened sharing ahead of switching it on: only the owner's own app can manage sharing, and a guest no longer receives the text of plain text tool results, which providers use for tools they have no mapping for. Sharing is still off by default.

## Maintenance review

Scope: `packages/server/src/server/session.ts` and its test, `packages/server/src/server/sharing/person-session-guard.ts` and its test, a comment in `sharing-runtime.ts` and the status paragraph of `docs/sharing.md`. The build role's independent review of the delivery found both gaps. Sharing management now uses the same owner-app rule as graph runs, so a local process admitted through the daemon's credential file cannot create an invitation. A `plain_text` tool detail keeps its label and icon and loses its text. Existing tests are extended with one case each. Two tests that switch sharing on failed on Windows in CI because sharing needs a Unix socket path and file modes; they now skip there, and `docs/sharing.md` says a Windows Host cannot run sharing. Not verified: that the owner's installed app passes the owner-app rule on this installation, and a real daemon with sharing on. The "Sharing with other people" inventory entry was reviewed and stays accurate. README unchanged.
