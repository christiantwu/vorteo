### Internal

- The Threads card removal is combined with the changes waiting for the next beta.

## Maintenance review

Scope: merge of the next beta's batch (folders in place of the project screens, the first message and sheet fixes, greyed out profiles in the picker, and the live interface changes), without text conflicts. Changed on both sides: `pinned-rows.tsx` keeps the batch's row layout and takes `showFolderList` from its shared module; the nine language files keep the batch's new text without the card's; `workspace-model-regressions.spec.ts` keeps both edits. The folders, first message and picker changes use nothing this branch removed. Finished threads now leave the sidebar 24 quiet hours after their starter handled the result, and this branch's release note says so. Active no longer lists idle Spaces on the standard themes; All still does. README overview and onboarding are unchanged.
