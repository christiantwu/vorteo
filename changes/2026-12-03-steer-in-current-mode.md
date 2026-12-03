### Fixes

- A worker message that asks for the session mode the coordinator is already in can still join its running turn, instead of waiting for a turn end that may depend on that message.

## Maintenance review

Found by independent review of the no-replacement change: with the time cap gone, a deferring message with a session mode always deferred before attempting a steer, which could wait forever when the coordinator needed it to finish its turn. Deferring senders now skip the mode switch when the live mode already matches and attempt the steer. Other callers keep the upstream mode-switch path unchanged. No dedicated test; the delivery and send suites pass. README overview and onboarding are unchanged.
