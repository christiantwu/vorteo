### Fixes

- A direct secondary Factory can recover an unstarted claim after release recipe inputs change on the default branch. The Builder opens on the current authorized commit.

## Maintenance review

The scheduler checks that the pending launch has no Builder session and that the registered checkout is clean at the original claim head. It persists the successor generation before updating the claim and issue branch together. Recovery completes the checkout fast-forward after an interrupted acknowledgement. Primary review and Builder publication keep their equal-base and protected-path checks. The Factory inventory records the change. README overview and onboarding are unchanged.
