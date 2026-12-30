### Fixes

- Reloading right after the last thread in a project is archived no longer leaves the archived thread in the sidebar. The startup copy could be a moment older than the saved list, and the app then asked the Host only for newer changes, so nothing removed the row.

## Maintenance review

Scope: when only the startup copy still lists a thread, space or project, the app drops that list's saved sync cursor and asks the Host for the full list once. No setting, stored format or Host change.
