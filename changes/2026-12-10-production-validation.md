### Fixes

- Keep Android toast access on Android so browser clients can load their settings and startup components.
- Keep Factory account selection inside provider routing during server startup.

## Maintenance review

Verified locked owner settings with an optional Dev environment. Refactored the upgrade preflight to pass repository lint while retaining the same installed-source and channel checks.
