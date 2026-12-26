### Fixes

- You can archive a thread when another thread in the same workspace has a schedule. Before, one scheduled thread kept every thread around it from being archived. A scheduled thread, a thread that started one, and the whole workspace still can't be archived until the schedule is removed.
- When a workspace is both protected and scheduled, the message again names both things to remove first.

## Maintenance review

Host workspace-lifecycle archive policy narrowed from workspace-wide to per-thread (plus cascaded descendants) for single-thread archive requests; README overview, wire schemas and onboarding are unchanged.
