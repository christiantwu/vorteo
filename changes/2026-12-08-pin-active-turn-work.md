### Changed

- Pinned the active turn's live expandable work/thinking row at the bottom right above the running turn footer while keeping mid-turn progress notes readable above in chronological order; completed turns and Full display mode preserve chronological order and normal turn collapse.

## Maintenance review

Added a focused pure helper `pinActiveTurnWork` in `packages/app/src/agent-stream/active-turn-work.ts` wired into `createStreamPresentation` with O(1) overlay group lookup wrappers and reading-anchor replacement continuity; no protocol, state, or migration changes required.
