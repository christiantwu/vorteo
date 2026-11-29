### Fixes

- The session Host saves Factory close evidence when a provider stops successfully on a graceful shutdown retry.

## Maintenance review

Factory close recovery uses the same completion path for an operator retry and graceful shutdown. The README overview and onboarding still apply.
