import {
  Activity,
  FileText,
  BookOpen,
  MessageCircleCheck,
  MessageCircleQuestion,
  MessagesSquare,
  ShieldCheck,
  Target,
  Users,
  Files,
  GitCompareArrows,
  GitPullRequest,
  ChartGantt,
  ChartPie,
  Globe,
  Images,
  Layers,
  Pin,
  TriangleAlert,
} from "lucide-react-native";
import { View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  SIDEBAR_UNIFIED_LEADING_SLOT,
  sidebarNavCalmIconProps,
} from "@/components/sidebar/icon-metrics";
import type { Theme } from "@/styles/theme";

const palette = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const calmPalette = (theme: Theme) => ({ color: theme.colors.foregroundExtraMuted });

const icons = {
  files: withUnistyles(Files),
  changes: withUnistyles(GitCompareArrows),
  pullRequest: withUnistyles(GitPullRequest),
  journal: withUnistyles(BookOpen),
  messages: withUnistyles(MessagesSquare),
  goal: withUnistyles(Target),
  subagents: withUnistyles(Users),
  backgroundWork: withUnistyles(Activity),
  plan: withUnistyles(FileText),
  question: withUnistyles(MessageCircleQuestion),
  questionsAnswered: withUnistyles(MessageCircleCheck),
  permission: withUnistyles(ShieldCheck),
  context: withUnistyles(ChartPie),
  setupSkills: withUnistyles(Layers),
  previews: withUnistyles(Images),
  livePreviews: withUnistyles(Globe),
  pin: withUnistyles(Pin),
  systemAttention: withUnistyles(TriangleAlert),
  buildQueue: withUnistyles(ChartGantt),
};

/**
 * Decorative heading marks share the task progress chart's footprint, or the sidebar leading slot.
 * Passing `sidebar` aligns standard-theme sidebar headings with the unified 16px / 1.65 stroke
 * sidebar icon scale while leaving docked (Strata) themes at 14px calm.
 */
export function TaskCardIcon({
  kind,
  size = 18,
  calm = false,
  sidebar = false,
}: {
  kind: keyof typeof icons;
  size?: number;
  calm?: boolean;
  sidebar?: boolean;
}) {
  const Icon = icons[kind];
  const frameStyle = sidebar || size <= 14 ? styles.sidebarFrame : styles.frame;
  return (
    <View
      style={frameStyle}
      testID={`task-card-icon-${kind}`}
      aria-hidden
      importantForAccessibility="no-hide-descendants"
    >
      {sidebar ? (
        <Icon uniProps={sidebarNavCalmIconProps} />
      ) : (
        <Icon size={size} uniProps={calm ? calmPalette : palette} />
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  frame: {
    width: 20,
    height: 20,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  // Matches SidebarLeadingSlot (Dashboard, Folders, Pinned, Factory) in the left sidebar.
  sidebarFrame: {
    width: theme.docked ? theme.iconSize.md : SIDEBAR_UNIFIED_LEADING_SLOT,
    height: 20,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  },
}));
