### Fixes

- Discover the fixed macOS ChatGPT Codex binary path independently in `findDefaultCodexBinary` and accept exact verified Codex build `0.169.0-alpha.11.1` alongside `0.162.1` for confined Lean Factory sessions.

## Maintenance review

Verified `findDefaultCodexBinary`, exact product-version token matching in `verifiedThreadRollback` (rejecting suffixed versions), and `verifyFactoryCodexConfig` on live `codex-cli 0.169.0-alpha.11.1` for both `checkout-write` and `no-tool-effects` boundaries.
