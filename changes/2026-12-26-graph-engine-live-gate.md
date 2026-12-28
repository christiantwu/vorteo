### Maintenance

- `ONE_ISSUE_GRAPH` and the app's `FACTORY_ONE_ISSUE` starter now handle `"out of date"` on `"Sensitive files"` and `"Existing tests"` (looping back to Build), and `factory/lean/practice/binding.ts` adds a fail-closed `mode: "live"` qualification gate requiring 20 consecutive distinct matched issues in practice mode for the exact graph version. Practice UI controls remain practice-only and live execution remains off.

## Maintenance review

Milestone 6 Slice 6C Commit 2.

- Added `"out of date"` (`outcomes` and `again`) to `"Sensitive files"` and `"Existing tests"` in `packages/server/src/server/factory/lean/practice/one-issue.ts` and `packages/app/src/graph-flows/model/starters.ts`, preserving full starter-to-Host shape parity (`packages/app/src/graph-flows/model/draft.test.ts`) and updating `packages/server/src/server/factory/lean/graph-live/doer.test.ts` to cover both `"out of date"` looping on `ONE_ISSUE_GRAPH` and failure fallback on graphs omitting `"out of date"`.
- Extended `packages/server/src/server/factory/lean/practice/binding.ts` with `BindingVerdict` `"live"`, pure qualification helpers (`whyNotLive`, `canBindLive`), disk-backed replay verifier (`readVerifiedPracticeReport`), and gated `bindLive` / `read` verification requiring `whyNotFollowable(graph) === null`, `matchedInARow >= matchesNeeded` (20 consecutive distinct issues) on the exact `(graphId, version)` and rules version, and `explicitLiveRequest: true`. Practice-only callers without `readPracticeReport` and `practice/control.ts` owner RPCs continue to refuse `mode: "live"`.
- Added negative and reload-persistence tests in `packages/server/src/server/factory/lean/practice/binding.test.ts`. Updated `docs/graph-engine.md` and `docs/vorteo-customizations.md`. No protocol or wire format changed; README unchanged because graph runs stay off unless a Host turns them on.
