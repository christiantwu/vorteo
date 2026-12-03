### Fixes

- A direct secondary Factory can start a Builder on an untouched claim after unrelated commits reach the default branch, including after a restart leaves a pending launch.

## Maintenance review

Recovery verifies the checkout, claim, issue trust and current dispatch policy before the Builder receives its first turn. The claim transition and exact-base review binding are described in the follow-up fragment. The Factory customization inventory covers this recovery. README overview and onboarding are unchanged.
