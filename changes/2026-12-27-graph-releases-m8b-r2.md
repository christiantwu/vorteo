### Fixes

- Harden Milestone 8 Slice 8B disconnected release action adapters (`packages/server/src/server/runs/releases/adapters.ts`):
  - Preserve pending append-only release record rows during tag publication on a shared checkout (checking `verifiedCheckout` or shared prepared state instead of calling `checkout.prepare()` again mid-release).
  - Require custody `artifactRequestFor` requests to match the exact artifact identity reported by verification (`report.artifact`), failing closed on missing or mismatched artifact identities.
  - Race `BranchEvidencePort.head()` against `AbortSignal` in `createReleaseMainGuardAdapter` so `stop()` and `close()` settle promptly even when `branch.head()` remains pending.
  - Reject invalid Git ref components and trailing dots (`rel/.beta`, `rel.lock/test`, `release.`, `@{`) in tag validation before touching checkout.
  - Align legacy placeholder rejection with Lean's `executor.ts` by also refusing `{previousVersion}` and `{targetVersion}` in both deploy and verify commands.

## Maintenance review

- Scope: Round-2 hardening in `packages/server/src/server/runs/releases/{adapters.ts,adapters.test.ts}` and this fragment. Protected files (`factory/lean/delivery/executor.ts`, `factory/lean/merge-gate.ts`, `bootstrap.ts`, `runs/daemon/open.ts`) remain completely untouched and the adapters remain disconnected from daemon startup.
- Compatibility & rollback: zero protocol, wire, or live daemon runtime changes.
- Evidence: Round-2 regressions in `adapters.test.ts` covering real `createDeliveryCheckout` shared-checkout deploy -> tag -> records preservation of pending append-only rows, artifact-identity mismatch rejection, prompt `stop()` and `close()` cancellation on hanging `branch.head()`, invalid Git ref tag rejections (`rel/.beta`, `rel.lock/test`, `release.`), and `{previousVersion}` / `{targetVersion}` placeholder rejection in both commands, plus `oxfmt`, `oxlint`, full workspace `typecheck`, and Gitleaks.
