### Fixed

- Updated the three Playwright turn-footer count assertions in `agent-message-submission.spec.ts` and `turn-collapse.spec.ts` from `getByRole("button", { name: /^Worked for/ })` to `getByText(/^Worked for/)` after PR #866 removed the tap-to-swap button role on `AssistantTurnFooter`.
- Scoped the rejected-submission alert assertion in `agent-message-submission.spec.ts` to `composer-input-area` so the dev console error alert banner does not cause a strict-mode collision.

## Maintenance review

Test-only fixes; no runtime or migration changes required.
