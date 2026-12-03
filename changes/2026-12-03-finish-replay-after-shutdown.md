### Fixes

- A finish notification still waiting for its coordinator's turn when the daemon stops is delivered once after restart, with the child's final report, instead of being sent twice or reported as "not running".

## Maintenance review

At shutdown the daemon refuses replayable agent messages not yet dispatched as a restart hold before finish subscriptions stop. The existing restart-hold path stores the captured outcome, and the restarted daemon delivers it without observing the child again. Other agent messages are still delivered in order at shutdown. A finish-subscriptions case covers delivery of the stored outcome after a hold refusal; the shutdown ordering in the daemon itself has no dedicated test. No wire change. README overview and onboarding are unchanged.
