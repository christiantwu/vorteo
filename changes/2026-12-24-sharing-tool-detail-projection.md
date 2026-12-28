### Maintenance

- A guest's copy of a tool call no longer carries worktree setup commands and logs, a sub-agent's session ID, or the raw input and output of a tool with no mapping. Sharing is still off by default.

## Maintenance review

Scope: `packages/server/src/server/sharing/person-session-guard.ts` and its test. The seventh security review found that a tool call's detail passed whole. Each detail variant is now rebuilt from named fields, and the timeline search and prompt list responses name their fields too, so a field added later stays hidden until it is listed. Commands, file paths, file text and output of mapped tools are still delivered because they are the shared content. The existing guard test case is extended. Not verified: a real daemon with sharing on. The "Sharing with other people" inventory entry was reviewed and stays accurate. README unchanged: no user-facing behavior ships.
