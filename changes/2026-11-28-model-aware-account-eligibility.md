### Fixes

- Factory and worker teams can select a Claude account for a preset when only another model family has exhausted its quota. Shared limits and account holds still apply.

## Maintenance review

Model-aware ranking uses the projected profile for local Factory launches, the frozen worker preset for dispatch and the saved execution model for recovery. Bare provider selections continue to consider every quota window.
