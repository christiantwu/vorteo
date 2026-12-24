### Maintenance

- Wired the guest session guard into the daemon's session and socket paths, with per-person rate limits, a frame size cap and lists served from each guest's own view. Nothing issues a guest session yet, so existing sessions behave as before.
- Added the unconnected pieces of read-only sharing: the admission step for a verified Google sign-in, the sign-in gateway and the daemon end of its link, and the owner's sharing management requests.
- Recorded in the sharing contract that a tool-less agent on the Host is not a sandbox.

## Maintenance review

Scope: `packages/server/src/server/session.ts`, `websocket-server.ts`, `authorization/service-restrictions.ts`, `packages/server/src/server/sharing/` (wiring, admission, guard, rule table, store, verifier, owner operations and the new `gateway/` directory, with tests), test additions in `session.test.ts` and `websocket-server.relay-reconnect.test.ts`, new `packages/protocol/src/sharing-management.ts`, and `docs/sharing.md`. Every added branch in the session and socket code is gated on a `person:` or `gateway:` principal, which no code path issues; two independent reviews found no change for owner, plugin, Hub or service sessions beyond one lookup per frame. Constructing the sharing state at daemon start touches no disk. The gateway, its link endpoint, admission and the owner requests are not constructed at startup, and the management schemas are not registered in the message unions, so no wire message, stored file or capability flag changes and no daemon advertises `sharing`. The "Sharing with other people" entry under Incomplete integrations is updated. README overview and onboarding are unchanged because nothing is usable.
