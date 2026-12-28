### Maintenance

- The command center search test waits until its list has stopped adding rows instead of a fixed 600 ms, so a slow test runner no longer reports rows drawn for the first time as needless redraws.

## Maintenance review

Scope: one browser test helper, `warmCommandCenterRows`. The test still fails when a live update redraws any row besides the changed one, and now also fails when rows never stop drawing. No product code, wire protocol, stored data or feature inventory change; README overview is unaffected.
