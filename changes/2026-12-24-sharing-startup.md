### Added

- Read-only sharing can be switched on by an operator with a private configuration file: the daemon then accepts a sign-in gateway on a private socket and answers the owner's sharing management requests. It is off by default and has no interface yet.

### Maintenance

- Fixed the fifth security review's findings: connection attempts and list requests are rate limited, a guest holds one subscription per kind and at most eight sessions, refused opens no longer end every guest session, a sign-in starts only from the gateway's own page, invitation tokens stay out of request addresses, and live events no longer carry provider or usage details.

## Maintenance review

Scope: `packages/protocol/src/messages.ts` (38 `sharing.*` management messages and the optional `features.sharing` flag, tagged for compatibility), `packages/server/src/server/bootstrap.ts`, `session.ts`, `websocket-server.ts`, `authorization/operation-permissions.ts`, `packages/server/src/server/sharing/` (new `sharing-config.ts`, `sharing-runtime.ts`, `gateway/link-transport.ts`, `gateway/gateway-process.ts`, and fixes across admission, guard, wiring, gateway and link), new `packages/server/scripts/share-gateway-entrypoint.ts`, and a "Running it" section in `docs/sharing.md`. With no `sharing/config.json` in the daemon home the daemon constructs nothing, listens on nothing and does not advertise `sharing`; an invalid file leaves it off with a warning. The new messages are additive and optional, and management requests need `access.manage`. Not verified: a live Google sign-in, a real daemon with sharing on, and the gateway entrypoint beyond a manual run. The "Sharing with other people" entry under Incomplete integrations is updated. README overview and onboarding are unchanged because there is no interface and it is off by default.
