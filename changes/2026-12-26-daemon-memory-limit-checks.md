### Fixes

- Host and Dev identity checks accept a healthy daemon that was started with its computed memory limit. Preview publishing does too once its broker is updated.

## Maintenance review

The supervisor starts its daemon either bare or with one memory limit: a quarter of the memory it can use, up to 12 GB. The native Host and Dev inspections and both preview helpers accepted only the bare command, so they refused a healthy daemon on a computer or container with enough memory. Each now accepts that one limit as well and still refuses any other option. The limit is computed where the daemon runs, so a container's check uses the container's memory. The Dev inspection also refuses a command with an empty argument, which it used to skip. Upgrades do not update the preview broker of a legacy Dev container, so an existing installation can keep the old check there. README overview and onboarding are unchanged.
