### Fixes

- Factory can retry paused runner cleanup after losing the close reply, a failed close ledger write, or failing to release the issue lease.
- A manual Factory pause survives failed cleanup and keeps the project paused when the installation resumes.

## Maintenance review

The session Host saves close evidence for the original managed account and pause before removing the session. Older peers retain the existing protocol. The repair affects recovery only, so the README overview and onboarding still apply.
