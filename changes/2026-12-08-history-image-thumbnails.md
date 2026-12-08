### Changed

- Show sent image attachments in message history as clickable 48×48 thumbnails that open the full-size image lightbox, instead of plain filenames.

## Maintenance review

- Scoped to `SharedQueueAttachments` and `UserMessage`; bounded in-memory URI cache (64 entries / 24 MiB) avoids unbounded growth, load failures fall back silently to a clickable filename button, and non-image files remain deferred until clicked.
