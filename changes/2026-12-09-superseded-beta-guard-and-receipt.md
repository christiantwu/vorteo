### Fixes

- Beta tagging checks for newer preparations immediately before creating the tag and stops if the manifest lacks a calendar version string. Builds can bind another installation’s acceptance to the prepared commit, branch and tree after the final fetch. Standalone receipt verification also checks the selected release branch.

## Maintenance review

Release tagging supports cross-installation acceptance receipts and detects superseded beta preparations.
