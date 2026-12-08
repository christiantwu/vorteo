### Fixed

- Restore click selection across the full body of profile selector tiles on web while keeping nested usage reset controls clickable without nesting `<button>` elements.

## Maintenance review

- Scoped to `ProfileSelectorTile` (`profile-selector-tile.tsx`); CSS has no `pointer-events: box-none`, so web now applies `pointerEvents: "none"` to non-interactive content wrappers while interactive descendants (such as `AccountUsageDetails`' reset wrapper) opt back in with `pointerEvents: "auto"`. Covered by a Chromium browser hit-testing test.
