### Improved

- Flattened `respond_to_permission.response` into a union-free flat MCP input schema with `Object.hasOwn`-guarded cross-variant field stripping and canonical `AgentPermissionResponseSchema.safeParse` validation, eliminating the last `oneOf` in the `paseo` MCP catalog.
- Removed top-level nullable `anyOf` unions from `update_checklist` (`mutation` and `mutations`) while still accepting `null` for omitted fields and rejecting unknown keys, and trimmed duplicated prose and verbose field labels so `update_checklist` drops from `6,683 B` to `3,136 B` and loads in full-catalog Antigravity sessions.
- Trimmed duplicated system-prompt prose and repeated boilerplate across `update_questions`, `append_journal`, `get_checklist`, `update_thread_goal`, `pause_goal`, `publish_preview`, `get_preview_feedback`, all 17 `browser_*` tools, `create_workspace`, `switch_agent_profile`, `create_agent`, `request_lead_launch`, `read_task_owner_evidence`, and `list_profiles`, reducing serialized MCP tool description overhead across the 77-tool catalog by 52.3% (`20,242 B` to `9,657 B`) and total serialized catalog size by 19.3% (`59,065 B` to `47,684 B`) without altering wire schemas or security rules.
- Added full-catalog MCP schema invariants (`type === "object"`, zero `oneOf`, nullable-only `anyOf`, `< 4,096 B` serialized per tool) and regression tests for `respond_to_permission` and `update_checklist` in `mcp-server.test.ts`.

## Maintenance review

`AGENTS.md` was reviewed and left unchanged (identical to `main`). `docs/vorteo-customizations.md` was updated under Open questions to document full-catalog compact, union-free `paseo` MCP tool schemas under 4 KiB. Verified with `npm run build:server`, full `mcp-server.test.ts` (`265/265`), affected unit suites (`117/117`), and live real-`agy` ACP E2E (`models.e2e.test.ts`).
