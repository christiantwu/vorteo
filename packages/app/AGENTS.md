# App instructions

These rules supplement the [root guide](../../AGENTS.md) for app and interface changes. Read [design](../../docs/design.md) and [QA](../../docs/qa.md) before editing UI.

## Route to the owning guide

| Change                                          | Read first                                                                                                                                                      |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Routes, startup, remembered or active workspace | [Expo Router](../../docs/expo-router.md)                                                                                                                        |
| Forms, menus, popovers or styles                | [Forms](../../docs/forms.md), [menus](../../docs/menus.md), [floating panels](../../docs/floating-panels.md), [Unistyles](../../docs/unistyles.md), as relevant |
| Hover interactions                              | [Hover](../../docs/hover.md), with the native/touch rule below                                                                                                  |
| Mobile panels or sidebar                        | [Mobile panels](../../docs/mobile-panels.md), [explorer sidebar](../../docs/explorer-sidebar.md)                                                                |

## Platform behavior

The app runs on iOS, Android, browser web and Electron. Default to cross-platform code.

| Need                            | Use                                                  |
| ------------------------------- | ---------------------------------------------------- |
| DOM or browser APIs             | `isWeb` from `@/constants/platform`                  |
| Native APIs                     | `isNative` from `@/constants/platform`               |
| Desktop bridge or Electron APIs | `getIsElectron()` from `@/constants/platform`        |
| Compact or wide layout          | `useIsCompactFormFactor()` from `@/constants/layout` |

- Guard DOM access with `isWeb`; never redefine platform gates locally. Use `Platform.OS` only for a specific OS requirement, not as a layout proxy.
- Prefer `.web.*` and `.native.*` modules for substantially different implementations. Use `.electron.*` for Electron-only behavior; Electron resolves those before `.web.*`. Keep inline gates small.
- Visual hover highlights and hover reveals use browser-owned CSS through `styles/hover.ts`, never React hover state, which stays stuck when layout moves an element from under a resting cursor. Keep JS hover for behavior CSS cannot express. Essential controls must remain visible on native and compact layouts, such as `isHovered || isNative || isCompact`. The hover guide's pointer pattern is for web; do not rely on it on native.
- Sidebar hover fills use `theme.colors.surfaceSidebarHover` (never `interactionHighlight` or `surface2`); multi-line sidebar rows need at least `theme.spacing[2]` top and bottom padding after `useSidebarRowDensity()`.
- Every sidebar bottom must render the canonical `<SidebarBottomFooter>` (`packages/app/src/components/sidebar/sidebar-bottom-footer.tsx`); never assemble footer primitives or customize bottom padding/rules per screen (see [design §12](../../docs/design.md#12-list-rows)).
- Explain every sidebar row icon in its hover card/tooltip with that exact icon, suppress duplicate nested icon bubbles inside an active row hover card, and use `ExecutionEnvironmentIcon` (`Monitor` + `KeyRound` for Host full account access; `Box` for Dev container); see [design §13](../../docs/design.md#13-status-pills-and-badges).
- Group adjacent mode choices with `<SegmentedControl>`, never as loose pills; see [design §4](../../docs/design.md#one-control-grammar-per-surface).
- On standard themes, prefer edge fades (`FadingSingleLineText`; native clips) over `...` ellipses for single-line UI chrome (everything except body prose), keeping full text accessible; Strata keeps ellipses (see [design §10](../../docs/design.md#10-copy-and-voice)).

## Vorteo behavior and delivery

- Vorteo has one product behavior. Do not add Paseo or Standard mode switches, saved product-mode preferences, or alternate rendering branches. Preserve runtime capability checks, permissions and platform differences.
- Settings belong to the installation. Profiles and shared resource definitions are independent of environments; explicit exclusions control availability. Credentials, paths and running work retain their environment ownership.
- Detect touch independently of width. Keep essential actions visible without hover, primary targets >=44 CSS px, and hover cards from intercepting navigation taps. Block browser pinch zoom on web, since interface zoom owns scaling; preserve keyboard focus, scrolling and independently selectable permissions.
- Verify the single product behavior on desktop and compact layouts, run focused tests and deliver authorized interface changes to the existing primary installation through [instance continuity](../../docs/instance-continuity.md). Respect the root restart-permission rule and the user's requested delivery stage.
- Publish each coherent, validated interface revision while continuing queued work. Tell the owner when a reload will show it. On a Lab installation, Host threads claim and edit the served interface directly through the [live checkout workflow](../../docs/task-delivery.md#deliver-in-live-dev-mode), check `node scripts/live-dev.mjs console-errors`, and [self-heal](../../docs/live-dev-mode.md#live-console-errors-and-self-healing) any browser runtime errors before finishing. GitHub integration follows separately. On a Reliable installation, use static web publication without restarting Host or Dev. If Reliable static publication is unavailable, follow the root guide’s managed Host source-update fallback instead of stopping at a handoff. Submit validated source for exact installation approval; never substitute a plain restart for an update.
- Ask for physical-device verification when emulation cannot prove behavior. Never launch macOS Playwright WebKit.

## Conversation card layout contract

- Use `TaskCard` and its direct `TaskCardHeader` child for every conversation card. They own width-adaptive insets (`usePanelSpacing`), 12px horizontal / 2px top / 8px bottom body insets, 20px icon column, fixed 44px heading, and vertical centering. List cards use flush-body so row and header controls align; prose keeps horizontal inset. Never add card-specific header padding, top margins, wrapping, or height overrides.
- Pass `TaskCardIcon` (or the 20px task flower) into `CardDisclosure`, followed by title, arrow, and count; its trailing slot holds passive status. Use `TaskCardTitle` without a disclosure, `TaskCardAction` for right-side heading buttons (ghost hover, card radius, 44px height; no local overrides), `TaskCardInfo` for explanations, and `TaskCardActions` to group controls. Keep long prompts and navigation in the scrollable body.
- Use `TaskCardRow` for task, queue and inline subagent list rows. Use `TaskCardRowIcon` for passive leading icons; its fixed slot shares the heading centerline, including status overlays. Do not add row-specific left padding or shrink icon columns around their glyphs.
- Sub-agent rows stay on one line with metadata immediately before their actions, without horizontal separators. Keep transient status in the heading and the fixed heading outside the scroll body.
- UI changes to these cards must pass the rendered geometry checks in `e2e/browser/scrolling-agent-cards.spec.ts` at desktop and compact widths. Extend those checks when adding a card. Inspect screenshots before delivery; do not update expectations merely to accommodate drift.
