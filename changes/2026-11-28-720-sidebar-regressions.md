### Fixes

- Switching between wide and compact layouts, opening Settings on a phone, or moving between workspaces no longer reloads the page you are on: the composer, its draft and a plugin's open page stay as they were (#720).

## Maintenance review

Regression fix for #723 (issue #720). The root layout wrapped the page in the phone maintenance line only on compact layouts with the app chrome, so a layout change, opening Settings (which hides the chrome) or a chrome change during navigation swapped the parent component and remounted the whole page. The wrapper is now always rendered and an `enabled` prop switches only its bar. App only; the indicator behaves as before. Reproduced with `plugin-host-ui.spec.ts`, which passes locally with the fix; `workspace-pane-remount.spec.ts` needs opencode and `plugin-modal-body.spec.ts` exceeds its time budget on this Host with or without #723, so CI judges both. No spec or helper changed. Updated the "Maintenance progress" inventory entry. README overview and onboarding are unchanged. Interface only; not installed.
