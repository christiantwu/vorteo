### Maintenance

- The guest's reading page draws its own sentence for the fixed codes the daemon now sends in place of an error's text and a switch of account or model, and draws nothing for a hidden notice.

## Maintenance review

Scope: `guest/wire.ts` (the row reader), one extended test in `gateway-server.test.ts`, the gateway README and the development demo's data. Follows the guard change that rebuilds a guest's timeline items from named fields; the page's dead `profile_switch` branch is removed. No route, policy, protocol or guard change. Checked in Chromium against the demo only. The "Sharing with other people" inventory entry is unchanged: it describes the page as plain text with no names, which still holds. README overview unchanged.
