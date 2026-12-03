### Fixes

- Child agent messages to one thread are always delivered in the order they were sent, even when some wait for the running turn and others arrive meanwhile. Explicit interrupts may still go first.

## Maintenance review

Agent message delivery now keeps one ordered lane per recipient with a single delivery worker that always takes the oldest ready batch. A batch that waits for the turn boundary goes back to the head of its lane, so later steers wait behind it; ready interrupts may overtake. Debounce, retry timing, owner-queue yielding, the 15-minute fallback and shutdown refusal of replayable notifications are unchanged. A deferral that happens after shutdown refusal began now refuses replayable messages instead of re-queueing them, which closes the second race in issue 792. Two delivery cases reproduce the independent review's reordering scenarios and fail without the change. README overview and onboarding are unchanged.
