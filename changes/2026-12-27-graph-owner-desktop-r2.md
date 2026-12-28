### Fixes

- Preserve connections to older Desktop main processes that do not implement `desktop_owner_credential` by catching the unknown-command bridge error and falling back cleanly to the saved password or local credential, and align `docs/vorteo-customizations.md` with the updated graph owner access rule.

## Maintenance review

- Scope: `packages/app/src/desktop/daemon/local-credential.ts`, `packages/app/src/runtime/host-runtime.test.ts`, and `docs/vorteo-customizations.md`.
- Evidence: targeted fallback regression tests (`host-runtime.test.ts`), `oxfmt`, `oxlint`, full 13-workspace `typecheck`, and Gitleaks.
