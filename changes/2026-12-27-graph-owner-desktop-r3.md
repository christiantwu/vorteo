### Fixes

- Clear `ownedLaunch` and revoke `desktop_owner_credential` immediately on unexpected desktop-managed daemon supervisor exit via a new `onExit` callback in `startDaemonInstance`.
- Require affirmative transport proof in `isDirectLocalPeer` (a verified string IPC `socket.server.address()` or a loopback TCP `remoteAddress` paired with an explicit loopback `Host` header), failing closed on incomplete request metadata or missing TCP `Host` headers.
- Classify on-disk `localCredential` connections on passwordless daemons as `"local"` instead of `"open"` so on-disk credentials stay unconditionally excluded from graph-run owner access.

## Maintenance review

- Scope: `packages/server/src/server/daemon-instance.ts`, `packages/desktop/src/daemon/daemon-manager.ts`, `packages/desktop/src/daemon/daemon-manager.test.ts`, `packages/server/src/server/websocket-server.ts`, `packages/server/src/server/session-admission-auth.ts`, `packages/server/src/server/auth.test.ts`, and `packages/server/src/server/session.test.ts`.
- Evidence: targeted regression tests for unexpected supervisor exit cleanup, incomplete metadata / missing TCP `Host` / non-loopback IPC `Host` refusal, and end-to-end passwordless `localCredential` vs `"open"` admission -> `canUseGraphRuns` checks, plus `oxfmt`, `oxlint`, workspace typechecks, and Gitleaks.
