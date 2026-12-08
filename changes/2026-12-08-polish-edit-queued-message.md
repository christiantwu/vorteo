### Changed

- Polish the edit queued message surface with composer-matched padding, auto-sizing input height, clickable thumbnails for newly added images, a bottom-left `+` Add images button matching the composer, and no local "Draft saved on this device" footer text or extra spacing above Cancel and Save.

## Maintenance review

- Scoped to `QueueEditEditor` (`edit-editor.tsx`) and its unit and browser tests; local draft failure alerts and retry controls remain intact, and the composer-style `+` button keeps `accessibilityLabel="Add images"` and tooltip support.
