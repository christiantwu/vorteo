### Maintenance

- Merge `main` into beta 26.12.2702, so the graph engine work merged after 26.12.2700 ships with it. The live Factory runner and the delivery and release graphs stay switched off.

## Maintenance review

Merge only, with no conflicts and no hand-edited source. Both sides changed `packages/app/src/screens/settings-screen.tsx` and this inventory, in different places. The incoming work adds the manual Storage page, access to graph runs for the desktop app and for a Host without a password, and the message that a finished helper sends again after a usage limit. Nothing at daemon startup opens the live Factory runner, the delivery graphs or the release graphs. README overview and onboarding are unchanged.
