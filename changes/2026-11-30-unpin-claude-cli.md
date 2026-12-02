### Fixes

- Remove the pinned `@anthropic-ai/claude-code` dependency from `@getpaseo/server` and drop managed packaged-CLI enforcement so daemons, the installation coordinator, and the durable session host resolve `claude` from `PATH` (including `~/.local/bin` fallback directories) like every other provider.
- Reuse `servicePath` in `scripts/install-execution-host.mjs` so legacy macOS Host daemon and coordinator launchd jobs include `~/.local/bin` and the owner's `PATH`.
- Unpin `PASEO_CLAUDE_PACKAGE` in `docker/base/Dockerfile` so new Dev images install current Claude Code instead of a stale `2.1.246` pin.
- Prune `@anthropic-ai/claude-agent-sdk`'s unused ~220 MB bundled per-platform `claude` binaries in installer release builds and Dev Docker images/releases, matching `packages/desktop/scripts/after-pack.js`.

## Maintenance review

Removes `packages/server/src/server/agent/providers/claude/packaged-cli.ts` and its test, removes `@anthropic-ai/claude-code` from `packages/server/package.json` and `package-lock.json`, simplifies `resolveProviderLaunch`, `checkProviderLaunchAvailable`, `claudeExecutableVersion`, `describeDefaultClaudeCli`, `daemon-worker.ts`, `execution-installation/main.ts`, `session-host-entrypoint.ts`, and `session-host/service.ts` to resolve `claude` from the effective provider `PATH` (with `~/.local/bin` fallback directories when `env.PATH` is not overridden, plus Windows `PATHEXT` case-insensitive test coverage in `provider-launch-config.test.ts`), updates `scripts/install-execution-host.mjs` to use `servicePath` for legacy Host launchd environments, unpins `PASEO_CLAUDE_PACKAGE` in `docker/base/Dockerfile`, prunes unused `@anthropic-ai/claude-agent-sdk-*` binaries in `scripts/installer/host-installation.mjs` and `docker/base/Dockerfile`, and updates `docs/providers.md` and `docs/docker.md`. No `docs/vorteo-customizations.md` inventory change needed; README overview and onboarding are unchanged. Not installed.
