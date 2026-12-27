### Maintenance

- A release whose tag reached GitHub without its page can get the page afterwards with one command.

## Maintenance review

Tooling and documentation only. `vorteo-release.mjs page` publishes the GitHub Release for a tag the remote already has on the named commit, through the same `createRelease` as `tag --release`. It never creates or moves a tag, and it runs only as the build role. Publishing 26.12.2603 needed this after its connection dropped between the tag and the page. The inventory entry on nested threads no longer describes the removed Threads card. README overview and onboarding are unchanged.
