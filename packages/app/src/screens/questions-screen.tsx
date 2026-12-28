import { router } from "expo-router";
import { useIsFocused } from "expo-router/react-navigation";
import { useEffect, type ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { requestGlobalQuestionsModal } from "@/open-questions/focus-request";

/**
 * Legacy `/questions` route kept only as a redirect: Questions always opens in the modal, so any
 * direct navigation or saved `/questions` tab returns to the previous route (or Home) and opens the
 * global Questions modal.
 */
export function QuestionsScreen(): ReactElement {
  const isFocused = useIsFocused();
  useEffect(() => {
    if (!isFocused) return;
    requestGlobalQuestionsModal();
    if (router.canGoBack()) router.back();
    else router.replace("/");
  }, [isFocused]);

  return <View style={styles.container} testID="questions-screen" />;
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.background,
  },
}));
