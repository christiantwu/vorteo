### Fixes

- Preserve replacement-daemon claim ownership during shutdown in `packages/server/src/server/runs/locks/run-locks.ts` and `packages/server/src/server/runs/service.ts`:
  - Enforce the shutdown invariant ("a daemon shutdown gives nothing back") inside `RunLocks` (`release()` is a no-op once closed, and delayed `take()`/`resume()` completions after `close()` never start new renewal timers) and `RunService.takeAndStart()` (refuse delayed post-close starts without releasing the remote claim).
  - Prevents a stale closing service whose `claims.take()` resolves past the 5-second shutdown timeout from releasing a deterministic claim already adopted by a replacement service retrying the same `runKey`.

## Maintenance review

- Scope: Round-4 fix in `packages/server/src/server/runs/locks/run-locks.ts`, `packages/server/src/server/runs/{service.ts,service.test.ts}`, and this fragment. Protected files remain completely untouched.
- Compatibility & rollback: zero protocol, wire, or schema changes.
- Evidence: two-service replacement regression in `service.test.ts` proving replacement Service B retains its active claim and starts its step while stale Service A refuses its delayed start with zero `claims.release` calls and bounded shutdown, plus `run-locks.test.ts`, `driver.test.ts`, `delivery.test.ts`, `open.test.ts`, `oxfmt`, `oxlint`, full workspace `typecheck`, and Gitleaks.
