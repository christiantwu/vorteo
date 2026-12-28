import React from "react";
import { Pressable, View } from "react-native";
import { Scan, X, ZoomIn, ZoomOut } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { useIsDockedChrome } from "@/appearance/shape";
import { MODAL_CLOSE_ICON_STROKE } from "@/components/adaptive-modal-sheet";
import { isWeb } from "@/constants/platform";
import { CAN_HOVER, hoverStyle, revealOnGroupHover } from "@/styles/hover";
import { useVortonTouch } from "@/vorton-touch";
import type { ZoomableViewportAction } from "./types";

interface ViewportToolbarProps {
  actions: ZoomableViewportAction[];
  maxScale: number;
  minScale: number;
  onReset: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  scale: number;
  visible: boolean;
}

interface ResolvedViewportAction extends ZoomableViewportAction {
  disabled: boolean;
}

export const ViewportToolbar = React.memo(function ViewportToolbar({
  actions,
  maxScale,
  minScale,
  onReset,
  onZoomIn,
  onZoomOut,
  scale,
  visible,
}: ViewportToolbarProps) {
  const { t } = useTranslation();
  const viewportActions: ResolvedViewportAction[] = [
    {
      icon: ZoomIn,
      label: t("message.diagram.zoomIn"),
      onPress: onZoomIn,
      disabled: scale >= maxScale,
    },
    {
      icon: ZoomOut,
      label: t("message.diagram.zoomOut"),
      onPress: onZoomOut,
      disabled: scale <= minScale,
    },
    {
      icon: Scan,
      label: t("message.diagram.resetZoom"),
      onPress: onReset,
      disabled: scale === 1,
    },
    ...actions.map((action) => ({ ...action, disabled: false })),
  ];

  return (
    <View style={styles.cluster} pointerEvents="box-none" testID="zoomable-viewport-toolbar">
      {viewportActions.map((action) => (
        <ViewportToolbarButton
          key={action.label}
          action={action}
          disabled={action.disabled}
          visible={visible}
        />
      ))}
    </View>
  );
});

function ViewportToolbarButton({
  action,
  disabled,
  visible,
}: {
  action: ZoomableViewportAction;
  disabled: boolean;
  visible: boolean;
}) {
  const Icon = action.icon;
  const docked = useIsDockedChrome();
  const isCompact = useVortonTouch();
  const iconSize = isCompact ? 22 : 20;
  const opticalClose = !docked && Icon === X;
  const resolvedSize = opticalClose ? Math.round(iconSize * 1.4) : iconSize;
  const buttonStyle = React.useCallback(
    ({ pressed }: { pressed: boolean }) => [
      styles.toolbarButton,
      isCompact ? styles.touchButton : styles.desktopButton,
      visible ? styles.button : styles.buttonReveal,
      !disabled && styles.buttonHover,
      pressed && !disabled && styles.buttonPressed,
      disabled ? styles.iconTintDisabled : styles.iconTint,
    ],
    [disabled, isCompact, visible],
  );
  return (
    <Pressable
      accessibilityLabel={action.label}
      accessibilityRole="button"
      disabled={disabled}
      hitSlop={isCompact ? 6 : 4}
      onPress={action.onPress}
      style={buttonStyle}
      testID={action.testID}
    >
      {/* Web tints through the button's CSS `color`, which follows `:hover`. Apply disabled
          opacity on the icon wrapper so `buttonReveal`'s 0 resting opacity is never overridden. */}
      <View style={disabled ? styles.disabled : undefined} pointerEvents="none">
        <Icon
          size={resolvedSize}
          strokeWidth={opticalClose ? MODAL_CLOSE_ICON_STROKE : undefined}
          color={isWeb ? "currentColor" : styles.icon.color}
        />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create((theme) => ({
  cluster: {
    position: "absolute",
    top: theme.spacing[3],
    right: theme.spacing[3],
    zIndex: 1,
    flexDirection: "row",
    maxWidth: "94%",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: theme.spacing[1.5],
  },
  toolbarButton: {
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    borderRadius: theme.shape.controlRadius,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.controlBorder,
    outlineWidth: 0,
    outlineColor: "transparent",
  },
  desktopButton: { width: 38, height: 38 },
  touchButton: { width: 44, height: 44 },
  button: {
    backgroundColor: theme.colors.surface2,
    opacity: 1,
    pointerEvents: "auto",
    _web: { userSelect: "none" },
  },
  // `visible` is false only on web without touch: shown while the viewport hover group is
  // hovered or focused (see index.web.tsx), and always shown on devices without hover.
  // The toolbar overlay is click-through, so shown buttons must opt back into pointer events.
  buttonReveal: {
    backgroundColor: theme.colors.surface2,
    _web: { userSelect: "none" },
    ...(CAN_HOVER ? revealOnGroupHover("zoom-viewport") : { opacity: 1, pointerEvents: "auto" }),
  },
  buttonHover: hoverStyle({ backgroundColor: theme.colors.surface3 }),
  buttonPressed: { backgroundColor: theme.colors.surface3 },
  disabled: { opacity: theme.opacity[50] },
  iconTint: hoverStyle({ color: theme.colors.foreground }, { color: theme.colors.foregroundMuted }),
  // Disabled buttons never reported hover, so they keep the muted tint.
  iconTintDisabled: { _web: { color: theme.colors.foregroundMuted } },
  icon: { color: theme.colors.foregroundMuted },
}));
