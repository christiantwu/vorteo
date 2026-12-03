import { createContext } from "react";
import type { View } from "react-native";
export const NativeSettingsRowContext = createContext<
  ((id: string, row: View | null) => void) | null
>(null);
