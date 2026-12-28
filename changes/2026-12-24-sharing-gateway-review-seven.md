### Fixed

- The share gateway refuses to start when a client address header is configured and it does not listen on a loopback address, where the header would be ignored without a word. It accepts a forwarded address with a port or in brackets, and logs one warning the first time the header is missing or unusable.
- The guest's page stops retrying after five failed connections in a row and offers the sign-in link, and a mangled thread address shows the list.

## Maintenance review

Scope: `gateway-process.ts` (start-up refusal, forwarded address parsing, one-time warning), `gateway-server.ts` (`/join` served with `Referrer-Policy: same-origin`), `guest/guest-client.ts` (retry limit, address decoding), and the existing configuration and invitation page tests extended. Seventh security review follow-up. No protocol, guard or route change. The retry limit and the mangled address were checked in Chromium against the demo; the warning is covered by reading, not by a test. "Running it" in `docs/sharing.md` and the gateway README are updated. The inventory entry and the README overview are unchanged: no user-visible feature changed.
