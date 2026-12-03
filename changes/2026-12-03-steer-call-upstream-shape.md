### Maintenance

- Ordinary steer dispatch calls the agent manager exactly as upstream does; only deferring agent messages pass the new fallback argument.

## Maintenance review

Restores upstream's three-argument `steerOrReplaceActiveTurn` call for non-deferring prompts, which the upstream schedule service test asserts. Behavior is unchanged. README overview and onboarding are unchanged.
