- Source upgrades can install a reviewed main commit over a tracked Host build when Git verifies preservation of installed changes. Installation status reports both the running and reviewed commits.

## Maintenance review

Source admission and fetch reuse the release preservation check. Upgrade responses derive the effective commit from installation evidence without writing it to the upgrade journal.
