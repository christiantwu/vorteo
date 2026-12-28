import { router } from "expo-router";
import { useIsFocused } from "expo-router/react-navigation";
import { Minimize2, Search, X } from "lucide-react-native";
import { useCallback, useMemo, useRef, useState, type ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useIsDockedChrome } from "@/appearance/shape";
import { MenuHeader } from "@/components/headers/menu-header";
import { ScreenTitle } from "@/components/headers/screen-title";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { Tooltip, TooltipContent, TooltipText, TooltipTrigger } from "@/components/ui/tooltip";
import { EditingTextInput, type EditingTextInputHandle } from "@/components/ui/text-input";
import { useIsCompactFormFactor } from "@/constants/layout";
import {
  computeExpandedQuestionsSubtitle,
  ExpandedOpenQuestionsWorkspace,
  useWorkspaceSingleColumn,
} from "@/open-questions/expanded-modal";
import { useQuestionFocusRequest } from "@/open-questions/focus-request";
import { useGlobalOpenQuestionsFeed } from "@/open-questions/global-card";
import type { Theme } from "@/styles/theme";
import { useVortonTouch, VORTON_INLINE_PILL } from "@/vorton-touch";

const ThemedSearchIcon = withUnistyles(Search);
const ThemedClearIcon = withUnistyles(X);
const ThemedSearchInput = withUnistyles(EditingTextInput, (theme) => ({
  placeholderTextColor: theme.colors.foregroundExtraMuted,
}));
const mutedIcon = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const renderLargeReturnToWindowIcon = (color: string) => <Minimize2 size={19} color={color} />;
const renderLargeCloseIcon = (color: string) => <X size={20} color={color} />;

/** Minimum workspace widths before the single-row header also keeps the counter text beside the filter field. */
const SUBTITLE_WITH_SEARCH_MIN_WIDTH = 860;
const SUBTITLE_ONLY_MIN_WIDTH = 460;

/**
 * Full-page `/questions` screen mounted directly in the primary content canvas on Desktop
 * (beside the live Home sidebar) and full-screen on Mobile, powered by the same FIFO queue,
 * filter pills, laptop outline rail, approvals, and photo replies as the expanded modal.
 */
export function QuestionsScreen(): ReactElement {
  const isFocused = useIsFocused();
  if (!isFocused) {
    return <View style={styles.container} />;
  }
  return <QuestionsScreenContent />;
}

function QuestionsScreenContent(): ReactElement {
  const { entries, leadingContent, leadingCount } = useGlobalOpenQuestionsFeed();
  const [filterText, setFilterText] = useState("");
  const searchInputRef = useRef<EditingTextInputHandle>(null);
  const resetFilterText = useCallback(() => {
    setFilterText("");
    searchInputRef.current?.reset();
  }, []);
  const goBack = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace("/");
  }, []);

  const docked = useIsDockedChrome();
  const isCompact = useIsCompactFormFactor();
  const touch = useVortonTouch();
  const { width, singleColumn, handleRootLayout } = useWorkspaceSingleColumn();
  const showSearch = entries.length > 1 || filterText !== "";
  const showSubtitle = showSearch
    ? width >= SUBTITLE_WITH_SEARCH_MIN_WIDTH
    : width >= SUBTITLE_ONLY_MIN_WIDTH;

  const subtitleText = useMemo(
    () =>
      computeExpandedQuestionsSubtitle({
        entries,
        leadingCount,
        compact: singleColumn,
      }),
    [entries, leadingCount, singleColumn],
  );

  // Back to the window over the page the owner came from, opened on the first waiting question.
  const firstKey = entries[0]?.key ?? null;
  const returnToWindow = useCallback(() => {
    goBack();
    if (firstKey) useQuestionFocusRequest.setState({ requestedKey: firstKey });
  }, [firstKey, goBack]);

  const titleContent = useMemo(
    () => (
      <View style={styles.headerTitleRow}>
        {isCompact ? (
          <Text style={styles.compactTitle} numberOfLines={1}>
            Questions
          </Text>
        ) : (
          <ScreenTitle style={styles.title}>Questions</ScreenTitle>
        )}
        {showSearch ? (
          <View style={[styles.searchInputWrap, touch && styles.searchInputWrapTouch]}>
            <ThemedSearchIcon size={docked ? 14 : 16} uniProps={mutedIcon} />
            <ThemedSearchInput
              ref={searchInputRef}
              initialValue={filterText}
              onChangeText={setFilterText}
              placeholder={
                width >= SUBTITLE_WITH_SEARCH_MIN_WIDTH
                  ? "Filter questions, descriptions, or options..."
                  : "Filter questions..."
              }
              style={styles.searchInput}
              returnKeyType="search"
              autoCapitalize="none"
              autoCorrect={false}
              testID="questions-screen-search"
            />
            {filterText.length > 0 ? (
              <PressHighlight
                onPress={resetFilterText}
                style={styles.clearButton}
                accessibilityRole="button"
                accessibilityLabel="Clear filter"
                dataSet={VORTON_INLINE_PILL}
                testID="questions-screen-search-clear"
              >
                <ThemedClearIcon size={docked ? 13 : 16} uniProps={mutedIcon} />
              </PressHighlight>
            ) : null}
          </View>
        ) : null}
      </View>
    ),
    [docked, filterText, isCompact, resetFilterText, showSearch, touch, width],
  );

  const headerRight = useMemo(
    () => (
      <View style={styles.headerRight}>
        {showSubtitle ? (
          <Text style={styles.subtitleBadge} numberOfLines={1} testID="questions-screen-subtitle">
            {subtitleText}
          </Text>
        ) : null}
        {firstKey ? (
          <Tooltip enabledOnDesktop enabledOnMobile={false}>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                leftIcon={docked ? Minimize2 : renderLargeReturnToWindowIcon}
                onPress={returnToWindow}
                accessibilityLabel="Return questions to a window"
                testID="questions-screen-return-to-window"
              />
            </TooltipTrigger>
            <TooltipContent side="bottom">
              <TooltipText label="Back to window" />
            </TooltipContent>
          </Tooltip>
        ) : null}
        <Tooltip enabledOnDesktop enabledOnMobile={false}>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              leftIcon={docked ? X : renderLargeCloseIcon}
              onPress={goBack}
              accessibilityLabel="Close questions"
              testID="questions-screen-close"
            />
          </TooltipTrigger>
          <TooltipContent side="bottom">
            <TooltipText label="Close" />
          </TooltipContent>
        </Tooltip>
      </View>
    ),
    [docked, firstKey, goBack, returnToWindow, showSubtitle, subtitleText],
  );

  const emptyAction = useMemo(
    () => (
      <Button variant="outline" size="md" onPress={goBack} testID="questions-screen-go-back">
        Go back
      </Button>
    ),
    [goBack],
  );

  return (
    <View style={styles.container} onLayout={handleRootLayout} testID="questions-screen">
      <MenuHeader titleContent={titleContent} rightContent={headerRight} />
      <ExpandedOpenQuestionsWorkspace
        entries={entries}
        leadingContent={leadingContent}
        leadingCount={leadingCount}
        active
        filterText={filterText}
        onResetFilterText={resetFilterText}
        emptyAction={emptyAction}
        testID="questions-screen-workspace"
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    minHeight: 0,
    backgroundColor: theme.colors.surface0,
  },
  headerTitleRow: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    marginRight: theme.spacing[2],
  },
  title: {
    flexShrink: 0,
  },
  compactTitle: {
    flexShrink: 0,
    fontSize: theme.fontSize.lg,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foreground,
    textAlign: "left",
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  subtitleBadge: {
    marginRight: theme.spacing[2],
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  searchInputWrap: {
    flex: 1,
    minWidth: 64,
    maxWidth: 360,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    paddingHorizontal: theme.spacing[2],
    height: 30,
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  searchInputWrapTouch: {
    height: 34,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    paddingVertical: 0,
  },
  clearButton: {
    width: 22,
    height: 22,
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
  },
}));
