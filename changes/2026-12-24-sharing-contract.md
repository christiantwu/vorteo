### Maintenance

- Added the design contract and schemas for sharing folders and workspaces with people signed in through Google. Nothing is reachable yet.
- A session whose principal starts with `person:` or `gateway:` is refused every operation until the sharing session guard exists.

## Maintenance review

Scope: new `docs/sharing.md` and `packages/protocol/src/sharing.ts`, a standalone module that no WebSocket message imports, and `sessionRestrictionsFor` in `authorization/service-restrictions.ts`, which now returns an empty allowlist for the two principal prefixes reserved for sharing. No daemon admits such a principal today, so no existing session changes. No wire change, no stored data and no capability flag. Added a "Sharing with other people" entry under Incomplete integrations and a row in the docs index. README overview and onboarding are unchanged because nothing is usable.
