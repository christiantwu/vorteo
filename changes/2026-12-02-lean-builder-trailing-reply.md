### Fixes

- Accept a standalone `FACTORY BUILDER PLAN` or `FACTORY BUILDER READY` line after summary prose (including CRLF line endings) in `builder-runtime.ts`, failing closed on repeated header lines, trailing text after the JSON payload, or oversized payloads so Lean Factory Builders no longer stall silently when they summarize their work before the structured reply.

## Maintenance review

Verified `readBuilderPlanReply` and `createProjectBuilderRuntime().capture` in `packages/server/src/server/factory/lean/builder-runtime.test.ts` (exact-prefix, trailing prose with inline header mentions, CRLF endings, idempotent re-capture, duplicate headers, trailing text, empty payload, and payload size limits) alongside existing `builder-git.posix.test.ts` and `builder-git.test.ts`.
