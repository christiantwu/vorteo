import { Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useThreadDetails } from "@/subagents/thread-details";
import type { SidebarStatusKeyState } from "@/utils/sidebar-agent-state";

/**
 * Under a thread line's tooltip: what it waits for, who runs it and what it has used. A run of a
 * graph is no thread and has none of these.
 */
export function ThreadDetailLines({
  serverId,
  agentId,
  state,
}: {
  serverId: string;
  agentId: string;
  state: SidebarStatusKeyState;
}) {
  const { runsOn, usage, waitReason } = useThreadDetails(serverId, agentId);
  const lines = [state === "waiting" ? waitReason : null, runsOn, ...usage].filter(Boolean);
  if (lines.length === 0) return null;
  return <Text style={styles.lines}>{lines.join("\n")}</Text>;
}

const styles = StyleSheet.create((theme) => ({
  lines: {
    marginTop: theme.spacing[1],
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
