### Fixes

- An explicit interrupt now reaches a busy thread even while earlier child messages wait for its turn to end, and a completion wait no longer stalls on messages sent after it began.

## Maintenance review

After a deferral, the lane worker takes ready interrupts from anywhere in the lane in order, instead of only from its head. Completion waits await only the receipts admitted before the wait, not the lane worker. One delivery case covers both and fails without the change. Found by independent Codex review of the lane rewrite. README overview and onboarding are unchanged.
