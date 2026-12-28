### Maintenance

- Close the first menu before opening the second in the Live Previews phone-width test.

## Maintenance review

Scope: `packages/app/src/previews/global-live-previews-card.browser.test.tsx` only. The browser test stub now positions menu backdrops as the app does, so the test must tap outside the open menu first. No behavior change; README overview is unaffected.
