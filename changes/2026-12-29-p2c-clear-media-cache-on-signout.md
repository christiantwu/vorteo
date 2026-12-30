### Security

- Cleared the `vorteo-media-v1` preview and question image cache automatically when a Host is removed, when Host authentication is rejected, or on `POST /auth/sign-out` so signed-out visitors on the same browser cannot read previously cached images.

## Maintenance review

Scope: `packages/app/public/push-worker-4b9606a047649c75.js`, `packages/app/src/web-push/browser.ts`, `packages/app/src/web-push/app-shell-worker.upgrade.test.ts`, `packages/app/src/push-notifications/index.web.ts`, and `packages/app/src/runtime/host-runtime.ts`. Verified with `browser.test.ts` (SHA-256 hash match), `app-shell-worker.upgrade.test.ts` (7/7 Chromium tests including `vorteo:clear-media-cache` and `POST /auth/sign-out`), `host-runtime.test.ts` (108/108), `oxfmt`, `oxlint`, and full monorepo `typecheck`. README unchanged.
