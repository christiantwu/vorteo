### Fixes

- An interface published from the live branch can still be replaced after `live-dev sync` moves that branch onto main. Before, the publisher refused every later page because the published commit was no longer in the branch's history.

## Maintenance review

`live-dev sync` records which main commit took over a replaced live commit, and the page builder and publisher accept that record as lineage. Source that never took the live changes is still refused. Scripts and one existing test; no app, daemon, protocol or storage change. Inventory: the Live dev mode entry stays accurate.
