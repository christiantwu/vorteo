### Maintenance

- Merge `main` at release 26.12.2700 into the live Factory runner bridge so both ship together. The bridge stays disconnected from daemon startup, and live mode stays off.

## Maintenance review

Merge only, with no conflicts and no hand-edited source. `packages/server/src/server/factory/lean/merge-gate.ts`, `packages/server/src/server/bootstrap.ts` and `packages/server/src/server/runs/daemon/open.ts` match `main`. README overview and onboarding are unchanged.
