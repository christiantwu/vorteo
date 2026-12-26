import { CardColumnAccessory } from "@/agent-stream/columns/card-column";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useHasPluginComposerPills } from "@/plugins";
import { memo, type ReactElement } from "react";

import { ChecklistCard } from "@/task-checklist/card";
import { JournalCard } from "@/journal/card";
import { OpenQuestionsCard } from "@/open-questions/card";
import { PreviewsCard } from "@/previews/card";
import { SetupSkillsCard } from "@/agent-skills/setup-skills-card";
import { ContextCard } from "@/components/context-breakdown/card";
import { BuildQueueCard } from "@/build-queue/card";
import { BackgroundWorkCard } from "@/background-work/card";

import { useIsCompactFormFactor } from "@/constants/layout";
import { usePaneContext } from "@/panels/pane-context";
import { PluginComposerPills } from "@/plugins";
import { useSessionStore } from "@/stores/session-store";
import { ParentAgentPill, useParentAgentId } from "@/subagents/parent";
import { useProviderSubagentsRefresh } from "@/subagents/select";
import type { TodoEntry } from "@/types/stream";

export const AgentTracks = memo(function AgentTracks({
  serverId,
  workspaceId,
  agentId,
  parentAgentId,
  tasks,
  hasPluginComposerPills,
}: {
  serverId: string;
  workspaceId: string;
  agentId: string;
  parentAgentId?: string | null;
  tasks: TodoEntry[] | undefined;
  hasPluginComposerPills: boolean;
}): ReactElement | null {
  const isCompact = useIsCompactFormFactor();

  return (
    <>
      {parentAgentId ? (
        <CardColumnAccessory>
          <ParentAgentPill serverId={serverId} parentAgentId={parentAgentId} />
        </CardColumnAccessory>
      ) : null}
      <OpenQuestionsCard key={`questions:${agentId}`} serverId={serverId} agentId={agentId} />
      {/* Previews come right after open questions and before tasks: both wait on the owner. */}
      <PreviewsCard key={`previews:${agentId}`} serverId={serverId} agentId={agentId} />
      <ChecklistCard
        key={`checklist:${agentId}`}
        serverId={serverId}
        agentId={agentId}
        tasks={tasks}
      />
      <JournalCard key={agentId} serverId={serverId} agentId={agentId} />
      <BuildQueueCard key={`build-queue:${agentId}`} serverId={serverId} agentId={agentId} />
      <ContextCard key={`context:${agentId}`} serverId={serverId} agentId={agentId} />
      <SetupSkillsCard key={`setup-skills:${agentId}`} serverId={serverId} agentId={agentId} />
      <BackgroundWorkCard
        key={`background-work:${agentId}`}
        serverId={serverId}
        agentId={agentId}
      />
      {hasPluginComposerPills ? (
        <CardColumnAccessory>
          <View style={styles.pills} testID="agent-history-plugin-pills">
            <PluginComposerPills
              serverId={serverId}
              workspaceId={workspaceId}
              agentId={agentId}
              compact={isCompact}
            />
          </View>
        </CardColumnAccessory>
      ) : null}
    </>
  );
});

export function AgentHistoryTracks({
  serverId,
  workspaceId,
  agentId,
}: {
  serverId: string;
  workspaceId: string;
  agentId: string;
  cwd: string;
}) {
  const tasks = useSessionStore((state) => {
    const session = state.sessions[serverId];
    // The daemon snapshot includes the latest checklist even outside the loaded timeline window.
    if (session?.serverInfo?.features?.agentTaskSnapshots)
      return session.agents.get(agentId)?.tasks;
    // COMPAT (2026-10): older daemons expose checklists only through loaded timeline events.
    return session?.agentTasks.get(agentId);
  });
  // The sidebar lists this thread's system sub-agents under it, the finished ones included.
  useProviderSubagentsRefresh(serverId, agentId);
  // With a composer the parent is a pill that leads the cards; a sheet shows its callout instead.
  const showsComposer = usePaneContext().host !== "sheet";
  const parentAgentId = useParentAgentId(serverId, agentId);
  const hasPluginComposerPills = useHasPluginComposerPills(serverId, workspaceId, agentId);
  return (
    <AgentTracks
      serverId={serverId}
      workspaceId={workspaceId}
      agentId={agentId}
      parentAgentId={showsComposer ? parentAgentId : null}
      tasks={tasks}
      hasPluginComposerPills={hasPluginComposerPills}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  pills: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[1], alignItems: "center" },
}));
