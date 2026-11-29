### Features

- The project menu offers Turn on Lean Factory when the Host supports it and Factory is off for that project. It names the project and the GitHub repository, says that Builders run on the Host Mac as the user its daemon runs as, not on the device showing the page, and turns Lean on only after you confirm. Afterwards the menu shows whether Lean Factory is on or paused, with Pause, Resume and Turn off beside it.

## Maintenance review

App only. The owner's app now sends `mode: "lean"` explicitly to the existing `factory.project.enable` through the unchanged owner-only path; no daemon or protocol change. The item appears only when the daemon advertises `factoryLean`, the Factory plugin is installed for that server and the project is off. Crew-only Instructions and Worker models are hidden for a Lean project. Cases added to `factory-project-actions.test.tsx` cover the feature gate, the explicit mode and repository, the paused readback, a slow remote lookup for an earlier project never replacing a later project's dialog, a pending submit closing only its own dialog, and a double press sending one enable. Updated the Lean Factory inventory entry. README overview and onboarding are unchanged. Not installed.
