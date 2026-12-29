### Maintenance

- Updated three settings tests so they load with the new saved Host feature helpers.

## Maintenance review

Scope: tests only, in `packages/app/src/provider-usage` and `packages/app/src/screens/settings`. Their stand-ins for `@/runtime/host-features` lacked the helpers added with faster phone resume, so the files failed to import. No app code changed. README unchanged.
