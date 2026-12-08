### Changed

- Made the floating Live Dev button draggable via mouse and touch with viewport clamping, smart popover orientation, and persisted position across reloads while preserving tap-to-open.
- Replaced the circled percent donut chart inside the profile selector (`PresetControls`) with clean text and the associated profile's neutrally colored provider icon.
- Aligned the mobile composer placeholder's left edge with the visual left edge of the `+` button and centered it vertically between the top edge and the bottom action row.

### Fixed

- Fixed dictation failure messaging clipping at the bottom edge of `DictationOverlay` by using the compact volume meter, `minHeight` sizing, and balanced vertical spacing.
- Flattened mobile phone dictation mode into a lower, tighter banner with all dictation controls on the bottom horizontal row instead of a tall 162px overlay with vertically stacked buttons.

## Maintenance review

Pure client UI layout and interaction polish; no maintenance, protocol, or migration changes required.
