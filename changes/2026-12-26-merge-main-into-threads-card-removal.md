### Internal

- The Threads card removal is combined with beta 26.12.2504 and release 26.12.2600.

## Maintenance review

Scope: merges of `main` at 26.12.2504 (projects as folders, postponed questions, repaired browser and installation tests) and at 26.12.2600 (a folder scope in Active, quicker Questions, steadier browser tests). Text conflicts were in tests only. In `scrolling-agent-cards.spec.ts` main unfolds the finished threads and measures the Threads card, and both are gone here, so this branch's lines stay; main's other changes to that spec are kept. `archive-finished-subagents.spec.ts`, which main changed, stays removed with the card it tests. Active now follows the opened thread while a folder scope is on, with the same step the folder list uses, so the phone strip asks for a thread's started threads only after it has switched to the folder list. No package or library patch changed. README overview and onboarding are unchanged.
