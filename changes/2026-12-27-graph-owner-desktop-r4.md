### Fixes

- Validate complete IPv4 addresses via `node:net`'s `isIPv4` in `isLoopbackAddress` and `isLoopbackHostHeader` (and require valid DNS labels for `*.localhost`) so non-IPv4 host headers beginning with `127.` such as `127.evil.com` or `127.0.0.256` are rejected by `isDirectLocalPeer`.

## Maintenance review

- Scope: `packages/server/src/server/websocket-server.ts` and `packages/server/src/server/auth.test.ts`.
- Evidence: targeted loopback-host regressions (`127.evil.com`, `127.0.0.1.nip.io`, `127.0.0.256`, `[::ffff:127.evil.com]`, `.localhost`, `foo..localhost`, plus valid IPv4/IPv6 loopback hosts), `oxfmt`, `oxlint`, full workspace `typecheck`, and Gitleaks.
