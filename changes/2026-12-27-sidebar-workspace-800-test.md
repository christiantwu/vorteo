### Testing

- Update the `Half-screen desktop layout` viewport in `sidebar-workspace.spec.ts` from 751px to 808px so it tests the narrowest pinned-sidebar desktop width just above the 800px raw compact threshold.

## Maintenance review

Test-only update on branch `fix/sidebar-workspace-800-test` from `cdaa6e495`: moves `Half-screen desktop layout` in `packages/app/e2e/browser/sidebar-workspace.spec.ts` from 751px to 808px to stay just above the 800px raw compact threshold while preserving every pinned-sidebar, toggle-alignment, Settings, and Explorer assertion.
