import { useMemo, type ReactNode } from "react";
import { useIsDockedChrome } from "@/appearance/shape";
import { CompactHeader } from "@/components/headers/compact-header";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import { OpenTabTitle, useTitleRepeatsWorkspace } from "./open-tab-title";
import { WorkspaceHeaderProjectRow } from "@/screens/workspace/workspace-header-project-row";

export { MobileWorkspaceTabSwitcher } from "./tab-switcher";
export { MobileHeaderQuickActions, MobileHeaderTabsMenuSection } from "./mobile-header-extras";

interface CompactWorkspaceHeaderProps {
  serverId: string;
  workspaceId: string;
  /** The tab on screen, which titles the header. Null while there is none. */
  activeTab: WorkspaceTabDescriptor | null;
  isLoading: boolean;
  title: string;
  subtitle: string;
  isSubtitleDistinct: boolean;
  /** Tab switcher and workspace menu. */
  children: ReactNode;
}

/**
 * The compact header with the active thread or tab title and controls. Standard themes render a
 * single row matching desktop tabs; docked themes (Strata) keep the second workspace/project/host
 * line beneath it, skipping the workspace name when the first thread already matches it.
 */
export function CompactWorkspaceHeader({
  isLoading,
  title,
  subtitle,
  isSubtitleDistinct,
  children,
  serverId,
  workspaceId,
  activeTab,
}: CompactWorkspaceHeaderProps) {
  const docked = useIsDockedChrome();
  const repeatsWorkspace = useTitleRepeatsWorkspace(activeTab, serverId, title);
  const workspaceName = activeTab && !repeatsWorkspace ? title : undefined;
  // Standard themes keep the mobile header to a single row showing the active thread/tab name,
  // matching desktop tabs; Strata keeps its two-row workspace subtitle.
  const projectRow = useMemo(
    () =>
      docked ? (
        <WorkspaceHeaderProjectRow
          workspaceName={workspaceName}
          subtitle={subtitle}
          isSubtitleDistinct={isSubtitleDistinct}
          serverId={serverId}
        />
      ) : undefined,
    [docked, workspaceName, subtitle, isSubtitleDistinct, serverId],
  );

  const titleLine = useMemo(
    () =>
      activeTab ? (
        <OpenTabTitle
          tab={activeTab}
          serverId={serverId}
          workspaceId={workspaceId}
          testID={repeatsWorkspace ? "workspace-header-title" : "workspace-header-open-tab"}
        />
      ) : null,
    [activeTab, repeatsWorkspace, serverId, workspaceId],
  );

  return (
    <CompactHeader
      navigation="menu"
      title={title}
      titleTestID="workspace-header-title"
      titleLine={titleLine}
      subtitle={projectRow}
      loading={isLoading}
      actions={children}
    />
  );
}
