### Fixed

- Reset `FileDropZone` drag state in window capture-phase `drop` and `dragend` listeners (and clamp `dragCounter` at zero on `dragleave`) so dropping media into a nested drop boundary such as the queued message editor (`QueueEditMediaInput`) clears the "Drop files here" overlay immediately instead of leaving it permanently visible.

## Maintenance review

Pure client drag-and-drop event handling fix; no maintenance, protocol, or migration changes required.
