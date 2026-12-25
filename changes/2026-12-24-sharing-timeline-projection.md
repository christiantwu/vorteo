### Maintenance

- A guest's copy of a thread now carries only the shared content: message text, reasoning and tool calls. Model and account names, error and notice text, task owners and plugin data no longer reach a guest's browser. Sharing is still off by default.

## Maintenance review

Scope: `packages/server/src/server/sharing/person-session-guard.ts`, its test and the gateway `README.md`. Saved timeline rows, live timeline events and the checklist response are rebuilt from named fields, so a field added to the schema later stays hidden until it is listed. A switch of account or model and a plugin item become a notice with a fixed code, which keeps the row and its position; projecting twice gives the same result. Tool call detail, including commands, file paths and file contents an agent read, is still delivered because it is the shared content. One case in the existing guard test covers the boundary. Not verified: a real daemon with sharing on. The "Sharing with other people" inventory entry was reviewed and stays accurate. README unchanged: no user-facing behavior ships.
