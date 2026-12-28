### Fixes

- Clicking an image or saved-page `vorteo-artifact:` link in conversation Markdown no longer fails with a `CancelledError` toast when background gallery invalidations or rapid clicks overlap the link lookup.

## Maintenance review

Scope: `usePreviewsActions` adds a direct `fetchGallery` action that stores fresh workspace gallery data without routing through TanStack Query's shared `observer.refetch({ throwOnError: true })`, and `ThreadArtifactsProvider` uses it with latest-click tracking so superseded or concurrent refreshes never surface `CancelledError`. No wire protocol, stored data, or feature inventory change; README overview is unaffected.
