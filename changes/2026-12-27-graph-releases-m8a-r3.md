### Fixes

- Publish initial release step receipts atomically in `claimStartedReleaseReceipt` (`packages/server/src/server/runs/releases/receipt-fence.ts`) by writing and syncing the complete `started` JSON payload to a private temporary file (`0600`) and linking it into `release-receipt.json` with `link(2)` so concurrent readers and competing claimants never observe an empty or partial receipt file.

## Maintenance review

- Scope: Round-3 atomic-claim fix in `packages/server/src/server/runs/releases/{receipt-fence.ts,releases.test.ts}` and this fragment. Existing release executor (`factory/lean/delivery/executor.ts`), `merge-gate.ts`, `bootstrap.ts`, and `runs/daemon/open.ts` remain untouched.
- Compatibility & rollback: zero protocol, wire, or live daemon runtime changes; temporary claim files are always unlinked in `finally`.
- Evidence: deterministic `beforeLink` concurrent-reader and competing-claimant regression in `releases.test.ts` proving absence before link, atomic complete-receipt publication on claim, clean `EEXIST` read of the winning receipt without damaged-JSON failure, and zero leftover temporary files, plus `oxfmt`, `oxlint`, full workspace `typecheck`, and Gitleaks.
