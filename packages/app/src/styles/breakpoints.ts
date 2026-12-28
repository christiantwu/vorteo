import { useWindowDimensions } from "react-native";

/** The widths Unistyles divides `{ xs, md }` style values at. */
export const BREAKPOINTS = {
  xs: 0,
  sm: 576,
  md: 800,
  lg: 992,
  xl: 1200,
};

/**
 * Whether a `{ xs, md }` style value would take its `xs` side. For styles that cannot use such a
 * value, because it becomes an `@media` rule on the web. Reads the raw window width, matching
 * `useIsCompactFormFactor` at 800 raw px.
 */
export function useIsBelowMd(): boolean {
  return useWindowDimensions().width < BREAKPOINTS.md;
}
