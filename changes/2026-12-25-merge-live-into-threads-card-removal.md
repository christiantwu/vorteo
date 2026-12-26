### Internal

- The Threads card removal is combined with everything in the next beta.

## Maintenance review

Scope: two merges, without text conflicts: the live interface changes made after the first batch, then the final batch. `agent-tracks.tsx` changed on both sides: the way back to the starter is now a card row that leads the cards, and the Threads card stays removed. `scrolling-agent-cards.spec.ts` changed on both sides in different tests. The batch's approvals from sub-threads appear in the Questions card, read the sub-threads themselves and use nothing the Threads card owned. The compact sidebar's new top icons, headings without a scroll line and Claude's new models do not touch this branch's files. README overview and onboarding are unchanged.
