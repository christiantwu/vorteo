### Fixes

- Factory keeps pause cleanup pending while it lacks authority to release an owned issue lease.
- Hosted startup reserves managed orphans for operator recovery when their saved Factory launch and original Host can be verified.

## Maintenance review

Startup uses its ordinary cleanup path for other orphans with a verified account binding. GitHub lease edits still have a race between the final body check and the update request. The README overview and onboarding still apply.
