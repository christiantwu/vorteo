### Maintenance

- A test of cancelled restarts no longer fails now and then on a slow computer.

## Maintenance review

Tests only. `cancelRestartDrain` refuses while a thread's preparation is still settling, which is the intended answer. The test in `agent-manager.test.ts` asked once and failed on GitHub's nightly run of 27 December; it now asks until the cancel is accepted. With that preparation slowed by 200 ms the old test fails the same way and the new one passes. README overview and onboarding are unchanged.
