### Fixes

- Lean Factory paused cleanup now settles already-closed legacy local runner records and stale held claims, deadlines, and pending events for GitHub-closed issues after a repository transitions to machine coordination, while preserving remote branches, runner workspaces, foreign custody, and unrelated sessions.
- Operational Factory Lead reply capture now accepts a single trailing fenced or standalone JSON decision object (failing closed on inline or fenced multi-decision ambiguity), clarifies the tool-less Lead decision schema in its brief, and replaces infinite invalid-reply reconcile loops with bounded turn-bound correction prompts.

## Maintenance review

Adds fail-closed reconciliation in `pause.ts` bound to exact `leanPauseId`, pinned released leases, pinned `held` claims, and pinned event/deadline IDs with `{ status: 200, body }` GitHub verification, plus single-pass ambiguity detection and turn-bound invalid-reply deduplication in `operation-runtime.ts` and `runner-adapters.ts`. README overview and onboarding are unchanged.
