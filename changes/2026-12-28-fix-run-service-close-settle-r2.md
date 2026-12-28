### Fixes

- Harden `RunDriver.close()` and `RunService.close()` shutdown draining in `packages/server/src/server/runs/engine/driver.ts` and `packages/server/src/server/runs/service.ts`:
  - Track and drain `graphOf()` (`ports.loadGraph`) and `store.create()` reads alongside `store.read()` during `driver.close()` without waiting on hung external ports.
  - Fence all driver entry points (`start`, `finish`, `trouble`, `briefReceived`, `answer`, `pause`, `resume`, `stop`, `loseClaim`, `recover`) and release pending `finish()` / `stopOnce()` waits on `starting.done` cleanly via `closedSignal` so resumed continuations cannot read deleted storage after shutdown.
  - Track and drain service-owned recovery storage reads (`records.list`, `records.read`, `graphs.load`) in `RunService.close()` and prevent `recover()` / `tryAgain()` from reentering the driver or reporting late `run-failed` errors after shutdown.
  - Return the exact post-append terminal `Decision` (`ended: endEffect.end`) from `advance()` and `recover()` on terminal `end`-only rounds without an extra disk read.

## Maintenance review

- Scope: Round-2 hardening in `packages/server/src/server/runs/engine/{driver.ts,driver.test.ts}`, `packages/server/src/server/runs/{service.ts,service.test.ts}`, and this fragment. Protected files remain completely untouched.
- Compatibility & rollback: zero protocol, wire, or schema changes; purely tightens shutdown draining and terminal return values.
- Evidence: deterministic regressions in `driver.test.ts` (delayed `stopOf()` graph load drain, pending `finish()` release on hung `startStep`, post-append terminal `ended: "Done"` from both `advance()` and `recover()`) and `service.test.ts` (concurrent `service.recover()` + `service.close()` + immediate `rm(runHome)`), plus 30/30 `delivery.test.ts` stress runs, `open.test.ts`, `oxfmt`, `oxlint`, full workspace `typecheck`, and Gitleaks.
