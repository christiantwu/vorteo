### Internal

- The Threads card removal is combined with beta 26.12.2504.

## Maintenance review

Scope: merge of `main` at 26.12.2504 (projects as folders, postponed questions, repaired browser and installation tests). One text conflict, in `scrolling-agent-cards.spec.ts`: main unfolds the finished threads and measures the Threads card, and both are gone here, so this branch's lines stay; main's other changes to that spec are kept. No package or library patch changed. README overview and onboarding are unchanged.
