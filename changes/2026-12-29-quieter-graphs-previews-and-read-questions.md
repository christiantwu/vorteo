### Changed

- Removed counts and status circles from Graphs and Previews in the expanded sidebar so both render quiet static line-art icons (`Workflow` and `Globe`), matching the collapsed sidebar rail.
- Added on-device read/unread tracking for open Questions (`read-store.ts`): the Questions bubble icon now displays a green dot only while unread waiting questions remain (or red on a system fault), removing the neutral yellow dot across the expanded sidebar, collapsed rail, scrolled toolbar, and compact mobile header.
- Replaced the static `?` icon in the All open questions modal header with the intelligent `QuestionsBubbleIcon` displaying the live waiting count (capped cleanly at `99+` for 100+ questions, switching to the checkmark icon at zero).

## Maintenance review

Checked all sidebar and header consumers of `useGlobalQuestionsSummary`, `QuestionsBubbleIcon`, `SidebarGraphsPageRow`, and `GlobalLivePreviewsCard`. Updated `docs/vorteo-customizations.md` and browser/unit test coverage for static Graphs/Previews icons, read/unread Questions tracking, modal count icon rendering, and `99+` fit bounds.
