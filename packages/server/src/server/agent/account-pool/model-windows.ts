import type { ProviderUsage } from "@getpaseo/protocol/messages";
import { normalizeClaudeManifestModelId } from "../providers/claude/model-manifest.js";

/** Only the Claude adapter declares single-family limits with these IDs. */
export function usageForLaunchModel(
  reading: ProviderUsage,
  providerType: string,
  model: string | null | undefined,
): ProviderUsage {
  if (providerType !== "claude") return reading;
  const canonical = normalizeClaudeManifestModelId(model);
  if (!canonical) return reading;
  const family = canonical.split("-")[1];
  const windows = reading.windows.filter(({ id }) => {
    const scoped = /^weekly_model_(opus|sonnet|haiku|fable|mythos)$/.exec(id);
    return !scoped || scoped[1] === family;
  });
  return windows.length === reading.windows.length ? reading : { ...reading, windows };
}
