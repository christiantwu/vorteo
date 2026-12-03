### Fixes

- A managed macOS Factory can select an OpenAI-signed Codex executable for its Builders through the local project publisher command.

## Maintenance review

The project provision binds the optional Builder executable to the assigned checkout, runner and managed account. The provider keeps its version, command, environment and effective sandbox checks. The Factory inventory covers the new option. Existing publisher entries and ordinary Codex sessions keep their executable selection. The README overview and onboarding still apply.
