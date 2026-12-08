### Fixed

- Fixed `<button> cannot contain a nested <button>` React console errors when opening the profile selector dropdown by moving `ProfileSelectorTile`'s press target to a sibling `PressHighlight` so `AccountUsageDetails`'s reset button no longer nests inside an outer `<button>`.

## Maintenance review

Matches the existing `PressHighlight` sibling press-target pattern used in `SidebarWorkspaceContextMenu`; preserves outer tile `testID`, layout, hover/press styling, and independent click handlers with unit regression coverage (`profile-selector-tile.test.tsx`). No protocol, state, or migration changes required.
