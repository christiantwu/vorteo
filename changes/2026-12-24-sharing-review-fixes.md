### Maintenance

- Hardened the unused sharing core after an independent security review: grants can be changed only by the owner or their issuer, only an invitation creates a person, issuer spellings share one identity, and path confinement no longer trusts a path checked earlier.
- A session whose principal is not the owner, a Hub or a service is now refused every operation, and the daemon's owner-only paths no longer treat a guest session as the owner.
- Added the table that classifies every daemon operation and message for a guest session. Nothing reads it yet.

## Maintenance review

Scope: `packages/server/src/server/sharing/` (`policy.ts`, `sharing-store.ts`, `workspace-path.ts`, new `person-operations.ts` and their tests), `packages/server/src/server/authorization/service-restrictions.ts` and its test, owner checks in `session.ts` and `websocket-server.ts`, `packages/protocol/src/sharing.ts` (length caps on ids and lists) and `docs/sharing.md`. The sharing modules are still not imported by the daemon and no client can reach them. The one live behavior change is the closed default: a session principal other than the owner, a plugin session, a Hub or a service gets no operations. No such principal is issued today, so owner, Hub, plugin and service sessions behave as before, which the existing authorization tests confirm. No wire message, stored file or capability flag changes. The "Sharing with other people" entry under Incomplete integrations is updated. README overview and onboarding are unchanged because nothing is usable.
