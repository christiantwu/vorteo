### Changed

- Anchor the draggable Live Dev button to its nearest viewport corner so resizing the window preserves its corner position, while migrating previously saved top-left positions.

## Maintenance review

- Scope: `packages/app/src/execution-installation/lab-page-status.web.tsx` and `packages/app/src/execution-installation/lab-page-status.browser.test.tsx`.
- Verification: Chromium browser tests covering tap-to-open, drag persistence, lower-right and top-left resize anchoring, and legacy storage migration.
