### Fixes

- `live-dev sync` records where the live work went before it rebuilds anything, so an interrupted rebuild cannot leave the published page stuck.

## Maintenance review

Moves one step of `live-dev sync` ahead of the reset, after the independent read of the publisher change. Scripts and docs only.
