### Fixed

- Fixed tooltips sticking open or flashing on replacement buttons after clicks on touch-capable devices paired with a trackpad or mouse (such as toggling the sidebar on Android with a Magic Trackpad). Hover-opening is now suppressed at the clicked coordinates until the pointer moves, and open hover tooltips dismiss when a hover pointer moves outside the trigger even if the browser drops `pointerleave`.

## Maintenance review

Scope: UI-only fix in `packages/app/src/components/ui/tooltip.tsx` with new regression tests in `tooltip.browser.test.tsx` and `tooltip.test.tsx`. No daemon, protocol, stored data, or capability flag changes. Preserves touch tap-to-open tooltips, keyboard Tab focus tooltips, Escape dismissal, and scroll behavior.
