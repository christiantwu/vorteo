import { access } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";

const pluginConfigSchema = z.object({
  plugin: z.array(z.union([z.string(), z.tuple([z.string(), z.unknown()])])).optional(),
});

export async function hasColdOpenCodeBridge(environment: Record<string, string>): Promise<boolean> {
  let config: unknown;
  try {
    config = JSON.parse(environment.OPENCODE_CONFIG_CONTENT ?? "{}");
  } catch (error) {
    // Leave malformed user configuration to OpenCode's normal error reporting.
    if (error instanceof SyntaxError) return false;
    throw error;
  }
  const parsed = pluginConfigSchema.safeParse(config);
  if (!parsed.success) return false;
  const hasBridge = parsed.data.plugin?.some((entry) => {
    const specifier = typeof entry === "string" ? entry : entry[0];
    return /^file:\/\/.*\/paseo-[a-f0-9]+\.mjs$/.test(specifier);
  });
  if (!hasBridge) return false;

  const home =
    (process.platform === "win32" ? environment.USERPROFILE : environment.HOME) || homedir();
  const configHome = environment.XDG_CONFIG_HOME || path.join(home, ".config");
  // OpenCode 1.19.6 installs in the XDG directory even when CONFIG_DIR is set:
  // the override adds another config directory rather than replacing that one.
  const directories = [path.join(configHome, "opencode")];
  if (environment.OPENCODE_CONFIG_DIR) directories.push(environment.OPENCODE_CONFIG_DIR);
  for (const directory of directories) {
    try {
      await access(path.join(directory, "node_modules", "@opencode-ai", "plugin", "package.json"));
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        (error.code === "ENOENT" || error.code === "ENOTDIR")
      )
        return true;
      throw error;
    }
  }
  return false;
}
