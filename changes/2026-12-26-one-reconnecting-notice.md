### Fixes

- Returning to a chat no longer shows "Reconnecting host" for a moment once its Host is back, or two such notices at once.

## Maintenance review

Scope: app only; no wire, daemon or stored-data change. On web a toast fades out as a copy of itself, and a hidden chat runs no animation, so a notice that left while its chat hid stayed there as a frozen copy and faded when the chat was shown again. `ToastViewport` (`components/toast-host.tsx`) now keeps the toast a panel had when it was hidden and shows the current one when it returns; iOS and Android are unchanged. A case in `panels/retained-chat-content.browser.test.tsx` covers both returns. GitHub's browser run on 26.12.2603 found this in `viewed-agent-timelines.spec.ts`, which stays as strict as it was. No feature, limitation or roadmap item changes. README is unchanged because the overview does not describe this notice.
