### Fixes

- Beta tagging checks for newer preparations immediately before creating the tag and stops if the branch version cannot be read. Builds can bind another installation’s acceptance to the prepared commit, branch and tree after the final fetch.

## Maintenance review

Release tagging supports cross-installation acceptance receipts and detects superseded beta preparations.
