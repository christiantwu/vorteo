### Fixes

- Allow archiving an unscheduled thread in a workspace where another sibling thread has an active standing schedule, while still refusing to archive the scheduled thread itself, any parent that would cascade-archive a scheduled (or running Vorteo System) child, or the workspace as a whole.
- Preserve the combined "Unprotect and remove schedules to archive" reason when a workspace is both protected and scheduled.

## Maintenance review

Host workspace-lifecycle archive policy narrowed from workspace-wide to per-thread (plus cascaded descendants) for single-thread archive requests; README overview, wire schemas and onboarding are unchanged.
