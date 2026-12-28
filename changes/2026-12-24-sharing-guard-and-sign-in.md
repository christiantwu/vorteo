### Maintenance

- Added the guest session guard and the Google sign-in verifier for sharing. Nothing calls them yet.
- Closed the second security review's follow-ups: timeline reads and list operations are held or constrained for guests, repeat grants replace instead of piling up, look-alike issuers are refused, and the move preview reports a change in who vouches for execution access.

## Maintenance review

Scope: `packages/server/src/server/sharing/` only: new `person-session-guard.ts` and `google-identity.ts` with tests, and changes to `person-operations.ts`, `sharing-store.ts` and `policy.ts` with their tests. No module is imported by the daemon, so no behavior, wire message, stored file or capability flag changes. The verifier uses `node:crypto` and adds no dependency. The "Sharing with other people" entry under Incomplete integrations is updated. README overview and onboarding are unchanged because nothing is usable.
