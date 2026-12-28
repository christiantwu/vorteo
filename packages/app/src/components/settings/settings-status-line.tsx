import { useMemo } from "react";
import { Text, View, useWindowDimensions } from "react-native";
import { settingsStyles } from "@/styles/settings";

/**
 * The live region stays mounted while idle, so its first message is announced.
 * Reserve two scaled lines, including when there is no status to announce. The text node keeps
 * the full message for assistive technology; numberOfLines only clips it visually. A copied
 * accessibilityLabel would also make the message match getByLabel queries for nearby fields.
 * `unclipped` lets a longer message grow past the two lines, where a narrow column would hide
 * what the owner has to do.
 */
export function SettingsStatusLine({
  message,
  testID,
  unclipped = false,
}: {
  message?: string | null;
  testID?: string;
  unclipped?: boolean;
}) {
  const { fontScale } = useWindowDimensions();
  const container = useMemo(
    () => ({ minHeight: STATUS_LINE_HEIGHT * 2 * fontScale, justifyContent: "center" as const }),
    [fontScale],
  );
  return (
    <View style={container}>
      <Text
        testID={message ? testID : undefined}
        numberOfLines={unclipped ? undefined : 2}
        accessibilityLiveRegion="polite"
        style={[settingsStyles.rowHint, lineStyle]}
      >
        {message || " "}
      </Text>
    </View>
  );
}
const STATUS_LINE_HEIGHT = 20;
const lineStyle = { lineHeight: STATUS_LINE_HEIGHT, marginTop: 0 };
