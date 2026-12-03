### Fixes

- Automatic stall reviews recognize rate-limit errors across providers. Eligible unfinished work can resume on the next minute tick after a reported cooldown.

## Maintenance review

The daemon records the retry time across restarts. Review admission still checks owner pauses, account quota, competing work and review budgets.
