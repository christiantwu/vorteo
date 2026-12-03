### Fixes

- Direct secondary Factories can recover an unstarted Builder whose saved workspace names the linked checkout as its repository root.

## Maintenance review

Recovery verifies the project’s private pool and Git’s reciprocal worktree links before inspecting or advancing a saved checkout. Paused Builder cleanup uses the same verified repository. The Factory inventory describes the custody check. The README overview and onboarding still apply.
