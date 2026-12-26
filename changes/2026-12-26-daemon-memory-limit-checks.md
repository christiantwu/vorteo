### Fixes

- Host and Dev identity checks and preview publishing accept a healthy daemon that was started with its computed memory limit.

## Maintenance review

The supervisor starts its daemon either bare or with one memory limit: a quarter of the memory it can use, up to 12 GB. The native Host and Dev inspections and both preview helpers accepted only the bare command, so they refused a healthy daemon on a computer or container with enough memory. Each now accepts that one limit as well and still refuses any other option. The limit is computed where the daemon runs, so a container's check uses the container's memory. README overview and onboarding are unchanged.
