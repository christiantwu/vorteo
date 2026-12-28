### Maintenance

- Added the sharing policy engine, the store for people, groups, grants and invitations, and workspace path confinement. Nothing calls them yet.

## Maintenance review

Scope: new files under `packages/server/src/server/sharing/` (`policy.ts`, `sharing-store.ts`, `workspace-path.ts` and their tests) and the contract in `docs/sharing.md` and `packages/protocol/src/sharing.ts`, where `trusted_host` now names the people it covers. The modules are not imported by the daemon, so no behavior, wire message, stored file or capability flag changes. Every store change other than issuing a grant or invitation is owner only. The "Sharing with other people" entry under Incomplete integrations is updated. README overview and onboarding are unchanged because nothing is usable.
