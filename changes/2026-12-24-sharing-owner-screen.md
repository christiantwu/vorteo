### Added

- Settings gains a Sharing section on a host whose owner switched sharing on: see who can read each workspace, invite a Google account read-only and copy the invitation link, revoke access or an unused invitation, and mark a workspace Private. Nothing new appears on a host with sharing off.

### Maintenance

- The daemon's sharing file accepts an optional `publicOrigin`, reported to the owner's interface so it can write invitation links.

## Maintenance review

Scope: new `packages/app/src/sharing/` (the screen and its model), `packages/app/src/demo/sharing-state.ts` (simulated records for the demo), the settings catalog, routes and settings screen registration, six sharing methods in `packages/client/src/daemon-client.ts`, an optional nullable `publicOrigin` on `sharing.get_overview.response` in `packages/protocol/src/sharing-management.ts`, and the optional `publicOrigin` setting carried through `sharing-config.ts`, `sharing-runtime.ts` and `owner-operations.ts`. The new wire field is additive and optional under the existing sharing compatibility gate. The Sharing section is listed only while a connected host advertises `features.sharing`, covered by one catalog test. Verified in the demo against simulated records only: listing, invite, revoke, remove and Private. Not verified: a daemon running with sharing on, a real invitation redeemed through the gateway, native and compact layouts. The "Sharing with other people" entry under Incomplete integrations and "Running it" in `docs/sharing.md` are updated. README overview and onboarding are unchanged because sharing is off by default and not yet usable end to end.
