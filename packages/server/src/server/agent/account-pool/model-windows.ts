import type { ProviderUsage } from "@getpaseo/protocol/messages";
import { normalizeClaudeManifestModelId } from "../providers/claude/model-manifest.js";

/** Display IDs may be lossy. Only the adapter's explicit family can exempt a window. */
export function usageForLaunchModel(
  reading: ProviderUsage,
  providerType: string,
  model: string | null | undefined,
): ProviderUsage {
  if (providerType !== "claude") return reading;
  const canonical = normalizeClaudeManifestModelId(model);
  if (!canonical) return reading;
  const family = canonical.split("-")[1];
  const windows = reading.windows.filter(
    ({ claudeModelFamily }) => !claudeModelFamily || claudeModelFamily === family,
  );
  return windows.length === reading.windows.length ? reading : { ...reading, windows };
}
