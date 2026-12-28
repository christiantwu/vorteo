import { useCallback, useMemo } from "react";
import { Archive } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { withUnistyles } from "react-native-unistyles";
import { SidebarFoldLine, SidebarLineAction } from "@/components/sidebar/fold-line";
import { useOptionalToast } from "@/contexts/toast-context";
import { useFolderThreadFoldStore } from "@/folders-view/state/thread-fold-store";
import { useArchiveAgent } from "@/hooks/use-archive-agent";
import {
  waitingQuestionsUnder,
  withWaitingQuestionsWarning,
} from "@/open-questions/archive-questions";
import { confirmDialog } from "@/utils/confirm-dialog";

const ThemedArchive = withUnistyles(Archive);

interface FinishedThread {
  serverId: string;
  id: string;
  isRun?: boolean;
}

/** Archives every finished thread of the line after the owner's yes, and says how many stayed. */
function useArchiveFinished(threads: readonly FinishedThread[]): () => void {
  const { t } = useTranslation();
  const toast = useOptionalToast();
  const { archiveAgent } = useArchiveAgent();
  return useCallback(() => {
    void (async () => {
      const byHost = new Map<string, string[]>();
      for (const { serverId, id } of threads) {
        byHost.set(serverId, [...(byHost.get(serverId) ?? []), id]);
      }
      let waiting = 0;
      for (const [serverId, ids] of byHost) waiting += waitingQuestionsUnder(serverId, ids);
      const confirmed = await confirmDialog(
        withWaitingQuestionsWarning(
          {
            title: t("sidebar.threadFamily.archiveFinishedTitle", { count: threads.length }),
            message: t("sidebar.threadFamily.archiveFinishedMessage"),
            confirmLabel: t("workspace.tabs.confirmations.archive"),
            cancelLabel: t("workspace.tabs.confirmations.cancel"),
            destructive: true,
          },
          waiting,
        ),
      );
      if (!confirmed) return;
      // A thread that started working since it was listed is refused by the Host and stays.
      const results = await Promise.allSettled(
        threads.map(({ serverId, id }) =>
          archiveAgent({ serverId, agentId: id, refuseIfBusy: true }),
        ),
      );
      const kept = results.filter((result) => result.status === "rejected").length;
      if (kept > 0) toast?.error(t("sidebar.threadFamily.archiveFinishedFailed", { count: kept }));
    })();
  }, [archiveAgent, t, threads, toast]);
}

/**
 * The one line that stands for a starter's finished threads, so a coordinator with dozens of them
 * shows the ones still at work. Pressing it shows or hides them; its archive button clears them.
 */
export function FinishedThreadsLine({
  starterKey,
  threads,
  ofRun,
  open,
  indentLevel,
}: {
  starterKey: string;
  threads: readonly FinishedThread[];
  ofRun: boolean;
  open: boolean;
  indentLevel: number;
}) {
  const { t } = useTranslation();
  const count = threads.length;
  const setFinishedShown = useFolderThreadFoldStore((state) => state.setFinishedShown);
  const toggle = useCallback(
    () => setFinishedShown(starterKey, !open),
    [open, setFinishedShown, starterKey],
  );
  // A run cannot be archived yet: it leaves with the thread that started it, and so do its steps.
  const archivable = useMemo(
    () => (ofRun ? [] : threads.filter(({ isRun }) => !isRun)),
    [ofRun, threads],
  );
  const archiveFinished = useArchiveFinished(archivable);
  const archiveButton = useMemo(
    () =>
      archivable.length === 0 ? null : (
        <SidebarLineAction
          icon={ThemedArchive}
          label={t("sidebar.threadFamily.archiveFinished")}
          onPress={archiveFinished}
          testID={`folder-finished-threads-archive-${starterKey}`}
        />
      ),
    [archivable.length, archiveFinished, starterKey, t],
  );
  return (
    <SidebarFoldLine
      label={t("sidebar.threadFamily.finished", { count })}
      accessibilityLabel={`${t("sidebar.threadFamily.finished", { count })}. ${t(
        open ? "sidebar.threadFamily.hideFinished" : "sidebar.threadFamily.showFinished",
      )}`}
      open={open}
      onToggle={toggle}
      indentLevel={indentLevel}
      testID={`folder-finished-threads-${starterKey}`}
      action={archiveButton}
    />
  );
}
