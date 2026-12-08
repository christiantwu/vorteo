### Changed

- Extended interactive card header hover highlights across the full header width (including underneath trailing header action buttons) consistently across Tasks, Journal, Queue, Artifacts, Goal, Open questions, Files, Subagents, Context breakdown, and other cards while keeping static headers non-hoverable and sidebar global cards free of double-highlighting.

## Maintenance review

Shared full-width hover ownership via `TaskCardHeaderHoverContext` in `task-card-styles.ts` without circular imports; no protocol, state, or migration changes required.
