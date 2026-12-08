### Changed

- Keep existing composer text and attachments visible above the active mobile dictation banner instead of hiding the message area into a blank gap, while still hiding the bottom toolbar behind the banner.

## Maintenance review

- Scoped to `packages/app/src/composer/input/state.ts`, `state.test.ts`, and `input.tsx`; desktop and empty-draft behavior remain unchanged, and bottom clearance keeps the visible text above the banner's top fade and failure status line.
