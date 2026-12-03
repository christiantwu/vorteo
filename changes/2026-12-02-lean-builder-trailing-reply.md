### Fixes

- Accept a standalone `FACTORY BUILDER PLAN` or `FACTORY BUILDER READY` line after summary prose (including CRLF line endings) in `builder-runtime.ts`, scanning line offsets directly so UTF-8 payload byte limits apply to the exact unnormalized slice and failing closed on any repeated or mixed structured header lines, trailing text after the JSON payload, or oversized payloads.

## Maintenance review

Verified `readBuilderPlanReply` and `createProjectBuilderRuntime().capture` in `packages/server/src/server/factory/lean/builder-runtime.test.ts` (exact-prefix, trailing prose with inline header mentions, CRLF endings, idempotent re-capture, duplicate headers, mixed plan/ready headers in both orders, trailing text, empty payload, and unnormalized CRLF byte-limit boundary cases) alongside existing `builder-git.posix.test.ts` and `builder-git.test.ts`.
