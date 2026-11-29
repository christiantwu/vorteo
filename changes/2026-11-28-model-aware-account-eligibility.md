### Fixes

- Factory and worker teams can select a Claude account for a preset when only another model family has exhausted its quota. Shared limits and account holds still apply.

## Maintenance review

Factory verifies the model used for quota selection before launching the first prompt. Worker recovery uses the current session configuration and falls back to the recorded runtime model. Ambiguous Claude limits and reports from older daemons apply to every model.
