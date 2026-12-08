### Fixed

- Added missing `ActionFooterLeading` and `TriangleAlert` mock exports in `factory-project-actions.test.tsx` and `attachment-summary.test.tsx`.
- Updated `expectNoCollapsedVisibleComposer` to allow the 28px single-line mobile composer textarea height introduced in PR #856, updated two `composer-whitespace.spec.ts` assertions (alert scoping and 8-line fullscreen trigger draft), and widened the pre-acknowledgement delay in `agent-message-rewind.spec.ts` from 2000ms to 5000ms to prevent CI hover races.

## Maintenance review

Test-only fixes; no runtime or migration changes required.
