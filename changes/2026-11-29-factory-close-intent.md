### Fixes

- The session Host retries saving Factory runner close evidence during graceful shutdown.

## Maintenance review

The Host records the close intent before stopping the runner. Factory requires close evidence before releasing the lease. The README overview and onboarding still apply.
