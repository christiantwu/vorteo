### Features

- Ignore the Dev container to keep Host updates working with Docker offline. Resume it later or permanently remove the registered container in General settings.

## Maintenance review

The coordinator and installer use the existing Host-only configuration after the owner ignores or removes Dev. Removal checks the container identity, protects active work and retains mounted data and a recovery image. Installation settings show pending cleanup when Docker is offline.
