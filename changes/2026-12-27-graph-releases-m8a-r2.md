### Fixes

- Harden Milestone 8 Slice 8A (`feat/graph-releases-m8a` Round 2): retain ticket ownership in `active` through `report.finish` and `report.trouble` settlement, replace separate lookup/write with an exclusive `O_CREAT | O_EXCL` initial receipt claim (`claimStartedReleaseReceipt`) so concurrent doers launch a side effect at most once, validate every ancestor directory beneath the trusted run root against symlinks, recheck cancellation after receipt claim before invoking any external side effect, and align all three preparation step briefs with `judgeFinish` (`gives` keys supplied as empty strings on `"blocked"`).

## Maintenance review

- Scope: Round-2 hardening across `packages/server/src/server/runs/releases/{graphs.ts,receipt-fence.ts,actions.ts,releases.test.ts}`. Existing release executor (`factory/lean/delivery/executor.ts`), `merge-gate.ts`, `bootstrap.ts`, and `runs/daemon/open.ts` remain untouched.
- Compatibility & rollback: zero protocol, wire, or live daemon runtime changes.
- Evidence: new regressions covering delayed `report.finish` and `report.trouble` guard deduplication, concurrent dual-doer exclusive launch fencing, ancestor-directory symlink rejection, stop-before-launch cancellation without invoking external ports, and `"blocked"` preparation endings across all three release graphs through real `RunDriver`/`judgeFinish`, plus `oxfmt`, `oxlint`, full workspace `typecheck`, and Gitleaks.
