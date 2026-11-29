### Fixes

- Managed Dev refuses Lean Factory activation before saving a repository claim that would block the Host.

## Maintenance review

The project service checks the installation home before activation. The two-daemon test exercises Dev refusal and subsequent Host activation with the coordinator.
