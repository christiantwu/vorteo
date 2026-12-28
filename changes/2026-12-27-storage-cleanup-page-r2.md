### Fixes

- Harden the manual Storage cleanup page (`feat/storage-cleanup-page` Round 2): bind reports, selections, and delete confirmations strictly to the scanned Host and idle-days rule (discarding stale async responses and capping batches at the 200-path protocol limit), preserve exact trailing whitespace in worktree paths, keep terminal-use tracking active even when automatic cleanup is disabled, apply cancellation and timeouts across the entire report including initial registry/agent reads, reconcile wire parsing of `acknowledged: false` so non-owners receive `owner_only` and owners receive `refused`, and separate `canUseWorktreeStorage` from `canUseGraphRuns`.

## Maintenance review

- Scope: Round-2 hardening across `packages/protocol/src/worktree-storage.ts`, `packages/server/src/utils/worktree.ts`, `packages/server/src/server/{session.ts,websocket-server.ts,worktree-storage/remove-merged.ts}`, `packages/app/src/screens/settings/system/{storage-cleanup-model.ts,storage-cleanup-section.tsx}`, tests, and `docs/protocol-compatibility.md`. Protected files (`merge-gate.ts`, `runs/daemon/open.ts`, and `bootstrap.ts` action refusals) remain unchanged.
- Compatibility & rollback: `acknowledged` accepts boolean on the wire while `WorktreeStorageSession` enforces `owner_only` first and refuses `acknowledged !== true`; `DaemonClient` still requires `acknowledged: true`.
- Evidence: new regressions covering trailing-whitespace worktree paths, recently closed terminal protection with automatic cleanup disabled, early `report()` abort during initial reads, wire-parsed `SessionInboundMessageSchema` `acknowledged: false` handling, and 200-path batch & Host/idle-days binding checks, plus full workspace typecheck, lint, format, and Gitleaks.
