import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { DASHBOARD_HOUR_MS, getDashboardWindow } from "./history";
import { DASHBOARD_AVAILABILITY, type DashboardEnvironment } from "./use-dashboard";

const EXPANDED = { expanded: true };
const COLLAPSED = { expanded: false };

function environmentStatus(environment: DashboardEnvironment) {
  const { samples, query, availability } = environment;
  const latest = getDashboardWindow(samples, 1).latest;
  const stale = latest && Date.now() - Date.parse(latest.at) >= 2 * DASHBOARD_HOUR_MS;
  let status: string | undefined;
  if (query.data?.access === "denied") status = "Dashboard access denied";
  else if (availability !== "available") status = DASHBOARD_AVAILABILITY[availability];
  else if (query.isError) status = "Could not refresh dashboard data";
  else if (stale) status = "Observation overdue";
  else if (!latest) {
    status = query.isPending ? "Loading dashboard data..." : "Waiting for first observation";
  }
  const issues = (status ? 1 : 0) + (latest?.unavailable.length ?? 0);
  return { latest, status, issues };
}

function EnvironmentStatus({ environment }: { environment: DashboardEnvironment }) {
  const { latest, status } = environmentStatus(environment);
  const { refetch, isFetching, isError } = environment.query;
  const retry = useCallback(() => void refetch(), [refetch]);
  return (
    <View style={styles.environment}>
      <Text style={styles.text}>
        {environment.label}
        {status ? " · " + status : ""}
      </Text>
      {latest && (
        <Text style={styles.label}>
          {status ? "Last available" : "Latest"} observation ·{" "}
          {new Date(latest.at).toLocaleString()}
        </Text>
      )}
      {latest?.unavailable.map((source) => (
        <Text key={source} style={styles.label}>
          {source}
        </Text>
      ))}
      {environment.availability === "available" && isError && (
        <Button variant="outline" style={styles.retry} loading={isFetching} onPress={retry}>
          Retry
        </Button>
      )}
    </View>
  );
}

/** One collapsed line for every environment status and unavailable source. */
export function DashboardAttention({
  environments,
}: {
  environments: readonly DashboardEnvironment[];
}) {
  const [open, setOpen] = useState(false);
  const toggle = useCallback(() => setOpen((current) => !current), []);
  const issues = environments.reduce((sum, env) => sum + environmentStatus(env).issues, 0);
  const summary =
    issues === 0
      ? "All sources reporting"
      : issues + (issues === 1 ? " source needs" : " sources need") + " attention";
  return (
    <View style={styles.attention}>
      <PressHighlight
        accessibilityRole="button"
        accessibilityState={open ? EXPANDED : COLLAPSED}
        style={styles.summary}
        onPress={toggle}
      >
        <Text style={issues ? styles.alert : styles.label}>
          {summary} · {open ? "Hide" : "Show"} sources
        </Text>
      </PressHighlight>
      {open && (
        <View style={styles.list}>
          {environments.map((environment) => (
            <EnvironmentStatus key={environment.serverId} environment={environment} />
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  attention: { borderBottomWidth: 1, borderBottomColor: theme.colors.border },
  summary: { minHeight: 44, justifyContent: "center" },
  list: { gap: theme.spacing[3], paddingBottom: theme.spacing[3] },
  environment: { gap: theme.spacing[1] },
  text: { color: theme.colors.foreground },
  label: { color: theme.colors.foregroundMuted },
  alert: { color: theme.colors.destructive },
  retry: { alignSelf: "flex-start" },
}));
