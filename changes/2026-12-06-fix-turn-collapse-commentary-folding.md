### Fixes

- Fold continuous multi-line and long in-turn assistant commentary behind the turn summary while keeping wakeup-triggered and idle-yielded replies visible across multi-wakeup turns.

## Maintenance review

Fixes a regression in turn collapse (`packages/app/src/agent-stream/turn-collapse/model.ts`) where pre-tool commentary paragraphs remained uncollapsed between the turn summary and final reply. README overview and onboarding are unchanged.
