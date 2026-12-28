### Features

- Enable safe graph owner access (viewing runs, stopping runs, managing saved graphs and practice, and answering or deleting run questions) for the desktop app on a daemon it manages via a memory-only spawn-pipe credential (`desktopCredential`, never written to disk or `process.env`) and for direct local app connections (`loopback` / local IPC without reverse-proxy forwarding headers) to passwordless Hosts.

## Maintenance review

- Scope: additive optional `hello.auth` variant `desktopCredential` in `@getpaseo/protocol`, `DaemonClient` credential selection in `@getpaseo/client`, spawn-pipe credential plumbing across `daemon-instance.ts`, `supervisor-entrypoint.ts`, `supervisor.ts`, `daemon-worker.ts`, and `packages/desktop`, plus direct-local peer verification in `websocket-server.ts` and `Session.canUseGraphRuns`.
- Security boundaries preserved: on-disk `local-credential` (`credential: "local"`), CLI/MCP/hub clients, service principals, plugins, routed and host-linked sockets, and remote, relayed, or reverse-proxied connections on passwordless Hosts remain strictly refused; `canMutateExecutionNodes`, `handleImportLiftHoldRequest`, and `handleDeleteCheckSetRequest` keep their existing password-only checks unchanged; `merge-gate.ts`, `bootstrap.ts`, and `runs/daemon/open.ts` remain untouched.
- Evidence: security-boundary tests covering `resolveSessionAdmission`, `readDesktopCredentialFromStdin`, `isDirectLocalPeer` (loopback, Unix socket, relay, LAN, `X-Forwarded-For`, non-loopback `Host`), `Session.canUseGraphRuns` / run questions / saved graphs, `DaemonClient` auth precedence, and Desktop `desktop_owner_credential` IPC, plus `format:check`, `lint`, and workspace typechecks.
