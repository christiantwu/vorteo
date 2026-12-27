### Maintenance

- The streaming performance command now runs both browser tests instead of silently skipping them.

## Maintenance review

Playwright keeps the streaming test switch while stripping Host settings and agent identity from the test environment. This changes test tooling only. The app, themes and onboarding are unchanged.
