import { useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { DashboardSample } from "@getpaseo/protocol/messages";
import { PressHighlight } from "@/components/ui/press-highlight";
import { SearchField } from "@/components/ui/search-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { isWeb } from "@/constants/platform";
import {
  DASHBOARD_RANGE_LABELS,
  DASHBOARD_RANGES,
  groupDashboardMetrics,
  NEWSLETTER_PROJECT,
  type DashboardRange,
} from "./projects";
import type { DashboardEnvironment } from "./use-dashboard";

const SELECTED = { selected: true };
const PRESSED_WEB = { "aria-pressed": true };
const UNPRESSED_WEB = { "aria-pressed": false };
const RANGE_OPTIONS = DASHBOARD_RANGES.map((value) => ({
  value,
  label: DASHBOARD_RANGE_LABELS[value],
}));

// Sample histories are immutable query results, so their key sets can be cached by identity.
const keyCache = new WeakMap<readonly DashboardSample[], readonly string[]>();
function sampleKeys(samples: readonly DashboardSample[]) {
  let keys = keyCache.get(samples);
  if (!keys) {
    const set = new Set<string>();
    for (const sample of samples) for (const key of Object.keys(sample.values)) set.add(key);
    keys = [...set];
    keyCache.set(samples, keys);
  }
  return keys;
}

/** Every project with a collected metric in any environment, for the project filter. */
export function useDashboardProjectNames(
  environments: readonly DashboardEnvironment[],
  newsletter: boolean,
): string {
  const keys = new Set(environments.flatMap(({ samples }) => sampleKeys(samples)));
  // A joined string keeps the selector stable across renders with the same projects.
  return groupDashboardMetrics([...keys], newsletter ? [NEWSLETTER_PROJECT] : [])
    .map(({ id, name }) => id + "\t" + name)
    .join("\n");
}

function webPressedState(selected: boolean) {
  if (!isWeb) return undefined;
  return selected ? PRESSED_WEB : UNPRESSED_WEB;
}

function EnvironmentFilter({
  value,
  label,
  selected,
  choose,
}: {
  value: string | null;
  label: string;
  selected: boolean;
  choose: (value: string | null) => void;
}) {
  const onPress = useCallback(() => choose(value), [choose, value]);
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityState={selected ? SELECTED : undefined}
      {...webPressedState(selected)}
      style={selected ? styles.chipSelected : styles.chip}
      onPress={onPress}
    >
      <Text style={selected ? styles.chipTextSelected : styles.chipText}>{label}</Text>
    </PressHighlight>
  );
}

export function DashboardToolbar({
  environments,
  environmentId,
  chooseEnvironment,
  projects,
  project,
  chooseProject,
  range,
  chooseRange,
  query,
  changeQuery,
}: {
  environments: readonly DashboardEnvironment[];
  environmentId: string | null;
  chooseEnvironment: (id: string | null) => void;
  projects: string;
  project: string | null;
  chooseProject: (project: string | null) => void;
  range: DashboardRange;
  chooseRange: (range: DashboardRange) => void;
  query: string;
  changeQuery: (query: string) => void;
}) {
  const projectOptions = useMemo<SelectFieldOption<string | null>[]>(
    () => [
      { id: "all", value: null, label: "All projects" },
      ...(projects ? projects.split("\n") : []).map((line) => {
        const [id = "", name = ""] = line.split("\t");
        return { id: "project:" + id, value: id, label: name };
      }),
    ],
    [projects],
  );
  const selectedProject = projectOptions.find(({ value }) => value === project) ?? null;
  return (
    <View style={styles.toolbar}>
      <View style={styles.project}>
        <SelectField
          toolbar
          field={false}
          label="Project"
          value={project}
          selectedDisplay={selectedProject}
          options={projectOptions}
          onChange={chooseProject}
          placeholder="All projects"
          emptyText="No projects"
        />
      </View>
      <View style={styles.group} accessibilityLabel="Dashboard environment">
        <EnvironmentFilter
          value={null}
          label="All environments"
          selected={environmentId === null}
          choose={chooseEnvironment}
        />
        {environments.map(({ serverId, label }) => (
          <EnvironmentFilter
            key={serverId}
            value={serverId}
            label={label}
            selected={environmentId === serverId}
            choose={chooseEnvironment}
          />
        ))}
      </View>
      <SegmentedControl
        accessibilityLabel="Dashboard time range"
        options={RANGE_OPTIONS}
        value={range}
        onValueChange={chooseRange}
      />
      <View style={styles.search}>
        <SearchField
          value={query}
          onChangeText={changeQuery}
          placeholder="Filter metrics"
          clearAccessibilityLabel="Clear metric filter"
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  toolbar: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[3],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  project: { minWidth: 160, maxWidth: "100%" },
  group: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[1] },
  chip: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  chipSelected: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.borderAccent,
    backgroundColor: theme.colors.surface2,
  },
  chipText: { color: theme.colors.foregroundMuted },
  chipTextSelected: { color: theme.colors.foreground },
  search: { flexGrow: 1, flexBasis: 180, minWidth: 0 },
}));
