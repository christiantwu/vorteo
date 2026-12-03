### Fixes

- Wait for the workspace sidebar save to settle before measuring Command Center file search layout stability.

## Maintenance review

Reviewed sidebar synchronization and the file search browser regression. The test waits for the existing pending-save indicator to disappear, with no arbitrary delay or changes to layout assertions or the document-wide layout shift threshold. Production behavior is unchanged.
