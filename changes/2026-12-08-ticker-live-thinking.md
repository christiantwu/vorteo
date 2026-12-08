### Added

- Surface live agent thinking inside the running turn news ticker (`RunningCommandTicker`) alongside running commands, stripping inline Markdown and smoothly streaming appended tokens or sliding trailing thought windows without delete-retype flicker.
- Skip empty or redacted thought items so the ticker falls back to the latest command instead of going blank.

## Maintenance review

Pure client UI enhancement; no maintenance, protocol, or migration changes required.
