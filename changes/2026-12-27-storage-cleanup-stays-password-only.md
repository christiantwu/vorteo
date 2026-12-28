### Maintenance

- Test that the desktop app and direct local connections to a Host without a password, which can now use graph runs, are still refused by Storage cleanup.

## Maintenance review

Tests only. Desktop owner access and the Storage page were built and reviewed separately, so neither tested the other. The existing owner access test in `session.test.ts` now also checks that `canUseWorktreeStorage` stays password-only for both kinds of connection. No feature, limitation or README change.
