### Fixes

- A direct secondary Factory can start a Builder on an untouched claim after unrelated commits reach the default branch, including after a restart leaves a pending launch.

## Maintenance review

Recovery preserves the issue branch and claim generation. It verifies the checkout, claim, issue trust and current dispatch policy before the Builder receives its first turn. The assignment records the policy commit for subsequent private plan authorization. The Factory customization inventory covers this recovery. README overview and onboarding are unchanged.
