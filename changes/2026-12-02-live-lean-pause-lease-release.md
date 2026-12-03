### Fixes

- Record created live Lean Factory lease comment identities in `recordLiveIssueComment` so live projects pause and release leases cleanly without failing `cleanupPending`.
- Strictly resolve pre-existing unrecorded held live lease comments during `releasePausedLease` by verifying the trusted authenticated GitHub author, exact issue URL, exact active lease body, and uniqueness (failing closed on missing, mismatched, ambiguous, or rehearsal-sentinel entries).

## Maintenance review

Verified live lease comment recording (including guarding against delayed POST responses overwriting a newer claim attempt or receipt), strict fallback resolution and refusal on untrusted/wrong-issue/ambiguous/null-sentinel cases in `packages/server/src/server/factory/lean/service.test.ts`, and end-to-end already-paused Lean drain `resume_all` recovery in `packages/server/src/server/factory/project/service.test.ts`.
