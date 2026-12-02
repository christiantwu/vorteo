### Fixes

- The Lean delivery tests use platform-appropriate custody checks and a consistent Git executable. Archived Claude session fixtures include their working directories. The plugin WebSocket test supplies its fixture token reader through daemon startup.

## Maintenance review

The daemon bootstrap accepts a token reader for the plugin test. The Lean delivery, session import and daemon fixtures exercise platform-specific paths and filesystem behavior.
