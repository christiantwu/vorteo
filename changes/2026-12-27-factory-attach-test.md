### Maintenance

- A Factory test no longer fails on a busy computer when another read takes the failure it set up.

## Maintenance review

Tests only. `lean/triage-authority.test.ts` makes one read of the repository fail and expects the failure in the delivery attachment. The project loop and the issue pass read the same address, and under load one of them could come first. The test now sets up the failure again until the attachment is hit. It still checks that no rejection is left unhandled. With the first failure forced onto the wrong read, the old test fails and this one passes. No feature, limitation or README change.
