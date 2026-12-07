### Fixes

- Release updates no longer fail with "the histories conflict" after a Host source update. When the release already holds every installed code change, differences in release notes, note fragments and version fields no longer block it.
- Combined source updates keep the key order of `package.json` and `package-lock.json`, so they no longer leave a reordered lockfile that conflicts with the next release.

## Maintenance review

Release upgrades accepted a release that was not a descendant of the installed commit only when a three-way merge was clean and equal to the release tree. Source batches install synthetic combine commits whose work reaches `main` as rebased pull requests, so the changelog, `changes/` fragments and lockfile always differed, and 26.12.700 was refused on this Host. `releaseContainedTree` now merges both ways (`-X ours`, `-X theirs`). It accepts only when every conflicting path and every installed path missing from the release is bookkeeping: the changelog, fragments, or manifests whose installed edits are version or key-order only. `releaseMetadata` validated manifests with zod passthrough, which rebuilt objects with declared keys first; it now keeps the parsed object. The runtime's git calls allow 64 MiB of output so the lockfile can be read. One test covers acceptance of the incident's shape and refusal of a conflicting code edit. Verified against the real installed and release commits. The installed coordinator still has the old check until it is updated. README overview and onboarding are unchanged.
