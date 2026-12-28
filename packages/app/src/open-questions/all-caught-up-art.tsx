import { useId } from "react";
import { View } from "react-native";
import Svg, {
  Circle,
  ClipPath,
  Defs,
  G,
  Line,
  LinearGradient,
  Path,
  Rect,
  Stop,
} from "react-native-svg";
import { withUnistyles } from "react-native-unistyles";

interface CaughtUpSvgProps {
  accent: string;
  surface: string;
  foreground: string;
  muted: string;
  extraMuted: string;
}

function AllCaughtUpSvg({ accent, surface, foreground, muted, extraMuted }: CaughtUpSvgProps) {
  const idBase = useId().replace(/:/g, "");
  const sunId = `${idBase}-sun`;
  const horizonId = `${idBase}-horizon`;
  const aboveId = `${idBase}-above`;
  return (
    <View
      accessible={false}
      aria-hidden
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Svg width={280} height={132} viewBox="0 14 280 132" fill="none" aria-hidden>
        <Defs>
          <LinearGradient
            id={sunId}
            x1="140"
            y1="74"
            x2="140"
            y2="104"
            gradientUnits="userSpaceOnUse"
          >
            <Stop offset="0%" stopColor={accent} stopOpacity={0.95} />
            <Stop offset="100%" stopColor={accent} stopOpacity={0.58} />
          </LinearGradient>
          <LinearGradient
            id={horizonId}
            x1="24"
            y1="102"
            x2="256"
            y2="102"
            gradientUnits="userSpaceOnUse"
          >
            <Stop offset="0%" stopColor={extraMuted} stopOpacity={0} />
            <Stop offset="20%" stopColor={extraMuted} stopOpacity={0.45} />
            <Stop offset="50%" stopColor={accent} stopOpacity={0.75} />
            <Stop offset="80%" stopColor={extraMuted} stopOpacity={0.45} />
            <Stop offset="100%" stopColor={extraMuted} stopOpacity={0} />
          </LinearGradient>
          <ClipPath id={aboveId}>
            <Rect x={0} y={14} width={280} height={88} />
          </ClipPath>
        </Defs>

        {/* Concentric sky arcs, soft atmospheric glow, and calm sun resting on the horizon */}
        <G clipPath={`url(#${aboveId})`}>
          <Circle cx={140} cy={100} r={86} fill={accent} fillOpacity={0.04} />
          <Circle cx={140} cy={100} r={62} fill={accent} fillOpacity={0.07} />
          <Circle cx={140} cy={100} r={42} fill={accent} fillOpacity={0.11} />
          <Circle
            cx={140}
            cy={102}
            r={80}
            stroke={extraMuted}
            strokeOpacity={0.18}
            strokeWidth={1}
          />
          <Circle
            cx={140}
            cy={102}
            r={58}
            stroke={extraMuted}
            strokeOpacity={0.26}
            strokeWidth={1}
            strokeDasharray="2.5 5"
          />
          <Circle
            cx={140}
            cy={102}
            r={39}
            fill={surface}
            fillOpacity={0.55}
            stroke={accent}
            strokeOpacity={0.25}
            strokeWidth={1}
          />
          <Circle cx={140} cy={102} r={24} fill={`url(#${sunId})`} />
          <Path
            d="M123 94 A19 19 0 0 1 157 94"
            stroke={foreground}
            strokeOpacity={0.26}
            strokeWidth={1.2}
            strokeLinecap="round"
          />
        </G>

        {/* Quiet horizon line */}
        <Line
          x1={24}
          y1={102}
          x2={256}
          y2={102}
          stroke={`url(#${horizonId})`}
          strokeWidth={1.25}
          strokeLinecap="round"
        />

        {/* Calm tapering reflections below the horizon */}
        <Line
          x1={94}
          y1={112}
          x2={186}
          y2={112}
          stroke={accent}
          strokeOpacity={0.48}
          strokeWidth={1.4}
          strokeLinecap="round"
        />
        <Line
          x1={110}
          y1={120}
          x2={170}
          y2={120}
          stroke={muted}
          strokeOpacity={0.34}
          strokeWidth={1.25}
          strokeLinecap="round"
        />
        <Line
          x1={122}
          y1={128}
          x2={158}
          y2={128}
          stroke={extraMuted}
          strokeOpacity={0.26}
          strokeWidth={1.15}
          strokeLinecap="round"
        />
        <Line
          x1={132}
          y1={136}
          x2={148}
          y2={136}
          stroke={extraMuted}
          strokeOpacity={0.18}
          strokeWidth={1}
          strokeLinecap="round"
        />

        {/* Quiet stars */}
        <Path
          d="M74 44 L75.3 47.7 L79 49 L75.3 50.3 L74 54 L72.7 50.3 L69 49 L72.7 47.7 Z"
          fill={accent}
          fillOpacity={0.7}
        />
        <Circle cx={206} cy={52} r={1.6} fill={muted} fillOpacity={0.5} />
        <Circle cx={96} cy={30} r={1.3} fill={extraMuted} fillOpacity={0.42} />
        <Circle cx={188} cy={34} r={1.2} fill={extraMuted} fillOpacity={0.38} />
      </Svg>
    </View>
  );
}

/** Calm horizon illustration for the All caught up empty state, styled with theme tokens. */
export const AllCaughtUpIllustration = withUnistyles(AllCaughtUpSvg, (theme) => ({
  accent: theme.colors.accent,
  surface: theme.colors.surface2,
  foreground: theme.colors.foreground,
  muted: theme.colors.foregroundMuted,
  extraMuted: theme.colors.foregroundExtraMuted,
}));

interface FilterEmptySvgProps {
  surface: string;
  muted: string;
  extraMuted: string;
}

function FilterEmptySvg({ surface, muted, extraMuted }: FilterEmptySvgProps) {
  return (
    <View
      accessible={false}
      aria-hidden
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Svg width={84} height={72} viewBox="0 0 84 72" fill="none" aria-hidden>
        <Circle cx={42} cy={36} r={28} fill={surface} opacity={0.9} />
        <Circle cx={39} cy={33} r={12} stroke={muted} strokeWidth={2} />
        <Path d="M48 42 L56 50" stroke={muted} strokeWidth={2.2} strokeLinecap="round" />
        <Path d="M35 33 H43" stroke={extraMuted} strokeWidth={1.75} strokeLinecap="round" />
      </Svg>
    </View>
  );
}

/** Quiet lens illustration shown when active filters hide all open questions. */
export const FilterEmptyIllustration = withUnistyles(FilterEmptySvg, (theme) => ({
  surface: theme.colors.surface2,
  muted: theme.colors.foregroundMuted,
  extraMuted: theme.colors.foregroundExtraMuted,
}));
