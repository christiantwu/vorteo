### Fixes

- Lean Factory paused cleanup now settles already-closed legacy local runner records and stale held claims, deadlines, and pending events for GitHub-closed issues after a repository transitions to machine coordination, while preserving remote branches and runner workspaces.
- Operational Factory Lead reply capture now accepts a single trailing fenced or standalone JSON decision object, clarifies the tool-less Lead decision schema in its brief, and replaces infinite invalid-reply reconcile loops with bounded correction prompts.

## Maintenance review

Adds fail-closed reconciliation in `pause.ts` for verified-closed legacy runners on GitHub-closed issues (leaving remote branches, workspaces, open issues, and machine-claim custody untouched) and strict trailing-JSON parsing plus bounded invalid-reply retry in `operation-runtime.ts`. README overview and onboarding are unchanged.
