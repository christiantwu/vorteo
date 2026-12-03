### Fixes

- Steady child traffic can no longer postpone a deferred agent message indefinitely, and a later message never overtakes an earlier deferred one when they request different session modes.

## Maintenance review

New steer messages join a waiting batch without resetting its retry timer; interrupts keep the two-second batch. Deferred steers are regrouped with later steers in admission order, and once a group waits, later steer groups wait behind it. The turn-boundary wake marker is cleared when a recipient's dispatch chain ends. One delivery case covers both orderings; it fails without the change. Independent Codex review of the previous head found these. README overview and onboarding are unchanged.
