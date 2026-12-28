### Fixes

- Close remaining Round-2 shutdown races in `packages/server/src/server/runs/engine/driver.ts` and `packages/server/src/server/runs/service.ts`:
  - Recheck `driverClosed` between the second `readRecord()` and `stopOf()` inside `stopOnce()` so a close arriving in between cannot launch a late `loadGraph` lookup.
  - Refuse `startRun()` / `takeAndStart()` cleanly when `service.close()` completes while a work-item claim acquisition is pending, releasing the acquired claim and throwing `DRIVER_CLOSING` if `driver.start()` is entered after close.
  - Track `step-queue` storage reads (`placesInQueue`, `readKnown`, `placesOf`) in `activeStorage`, guard `queue.recheck()` and `queue` error reporting on `!closed`, and suppress post-close `run-failed` reporting from late recovery retries (`failed()`) and background effects (`follow()`).

## Maintenance review

- Scope: Round-3 hardening in `packages/server/src/server/runs/engine/{driver.ts,driver.test.ts}`, `packages/server/src/server/runs/{service.ts,service.test.ts}`, and this fragment. Protected files remain completely untouched.
- Compatibility & rollback: zero protocol, wire, or schema changes.
- Evidence: deterministic regressions in `driver.test.ts` (close between second `stopOnce` record read and `stopOf`) and `service.test.ts` (delayed claimed `startRun` released and refused on close; delayed `runEnded()` rejection during scheduled recovery retry suppressed after close; `step-queue` borrowed-thread read fenced on close), plus `delivery.test.ts`, `open.test.ts`, `oxfmt`, `oxlint`, full workspace `typecheck`, and Gitleaks.
