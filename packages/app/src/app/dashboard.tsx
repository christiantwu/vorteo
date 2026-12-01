import { useCallback, useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { router } from "expo-router";
import type { DashboardSample } from "@getpaseo/protocol/messages";
import { PageLayout } from "@/components/page-layout";
import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import { PressHighlight } from "@/components/ui/press-highlight";
import { Button } from "@/components/ui/button";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isWeb } from "@/constants/platform";
import {
  getHostRuntimeStore,
  useHosts,
  useHostRuntimeSnapshot,
  type HostRuntimeSnapshot,
} from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { useShallow } from "zustand/react/shallow";
import { useDirectoryDemand } from "@/hooks/use-directory-demand";
import { useFetchQuery } from "@/data/query";
import { fetchAuthorizedDashboardHistory } from "@/screens/dashboard/cache";
import { DashboardOverview } from "@/screens/dashboard/overview-view";
import { NewsletterPortfolio } from "@/screens/dashboard/newsletter-portfolio";
import {
  getNewsletterSource,
  isLegacyNewsletterMetric,
  selectNewsletterSource,
  type NewsletterSource,
} from "@/screens/dashboard/newsletter";
import {
  installationHostServerId,
  readExecutionInstallation,
} from "@/execution-installation/policy";
import { DashboardScopeControls } from "@/screens/dashboard/scope-controls";
import {
  dashboardAuthorizationIdentity,
  dashboardDirectoryReady,
  dashboardScope,
  effectiveDashboardScopeSelection,
  isDashboardThreadActive,
  isDashboardWorkspaceActive,
  scopedDashboardHistoryKey,
  UNSCOPED_DASHBOARD,
} from "@/screens/dashboard/scope";
import {
  campaignStatus,
  combineDashboardSources,
  dashboardPointContributors,
  sharedMetricIdentity,
  type DashboardCoverage,
} from "@/screens/dashboard/combined";
import {
  DASHBOARD_AVAILABILITY,
  useDashboardSources,
  type DashboardEnvironment,
} from "@/screens/dashboard/use-dashboard";
import {
  DASHBOARD_HOUR_MS,
  getDashboardWindow,
  isDashboardIntervalMetric,
  type DashboardBucket,
} from "@/screens/dashboard/history";
import { toggleCard, useDashboardPreferences } from "@/screens/dashboard/preferences";

const titles: Record<string, string> = {
  workspaces: "Active workspaces",
  projects: "Active projects",
  projectRegistrations: "Active project registrations",
  tokens: "Latest reported token counts",
  apiUsd: "Modeled API-equivalent cost",
  intervalTokens: "Observed tokens since last hourly sample",
  intervalApiUsd: "Modeled API-equivalent cost since last hourly sample",
  reporting: "Threads reporting token usage",
  threads: "Recorded threads",
  subscribers: "Newsletter subscribers",
  newsletterEligible: "Eligible newsletter subscribers",
  synPlayers: "Mira active players today",
  synSessions: "Mira sessions today",
  synMinutes: "Mira active minutes today",
  synCrashes: "Mira crashes today",
  synReturning: "Returning Mira players today",
  synD7: "Day-seven return rate (%) · today so far",
  synCohort: "Players first seen seven days ago",
  synPlayMinutes: "Mira play minutes today",
  synRejoins: "Mira rejoins today",
  synRoomFull: "Mira full-room events today",
  synPeak: "Mira peak concurrent players today",
};
const campaignTitles: Record<string, string> = {
  newsletterCampaignSent: "Newsletter sent",
  newsletterCampaignDelivered: "Newsletter delivered",
  newsletterCampaignUniqueClicks: "Unique campaign clicks",
  newsletterCampaignClickers: "Total campaign clicks",
  newsletterCampaignComplaints: "Newsletter complaints",
  newsletterCampaignUnsubscribes: "Newsletter unsubscribes",
  newsletterCampaignHardBounces: "Newsletter hard bounces",
  newsletterCampaignSoftBounces: "Newsletter soft bounces",
  newsletterCampaignUniqueOpens: "Newsletter unique opens",
};

function metricTitle(key: string, at?: string) {
  if (titles[key]) return titles[key];
  const separator = key.indexOf(":");
  if (separator === -1) return key;
  const kind = key.slice(0, separator);
  const subject = key.slice(separator + 1);
  if (!subject) return key;
  if (kind === "newsletterSource") return "Eligible subscribers from " + subject;
  const utcDay = at ? at.slice(0, 10) + " UTC" : "UTC day";
  if (kind === "miraCampaignJoins") return "Mira joined sessions · " + subject + " · " + utcDay;
  if (kind === "miraCampaignPlayers")
    return "Distinct tagged player IDs · " + subject + " · " + utcDay;
  if (campaignTitles[kind]) return campaignTitles[kind] + " · Campaign " + subject;
  if (kind.startsWith("factory-")) {
    const stage = kind.slice("factory-".length).replaceAll("-", " ");
    return "Factory items in " + stage + " · " + subject;
  }
  const labels: Record<string, string> = {
    releases: "GitHub release records",
    closed: "Factory closures today",
    arrivals: "Factory arrivals today",
    oldest: "Oldest open Factory ticket (days)",
    open: "Open Factory tickets",
    qualifiedMerges: "Factory merges today (UTC)",
    firstAdmissions: "First Factory label admissions today (UTC)",
    oldestOpenDays: "Oldest open Factory issue (days since creation)",
    issueClosures: "Issues closed after a Factory merge today (UTC)",
  };
  return labels[kind] ? labels[kind] + " · " + subject : key;
}
function metricValue(key: string, value: number) {
  return key === "apiUsd" || key === "intervalApiUsd"
    ? value.toLocaleString(undefined, { style: "currency", currency: "USD" })
    : value.toLocaleString(undefined, { maximumFractionDigits: 1 });
}

function Metric({
  id,
  points,
  days,
  latest,
  coverage,
}: {
  id: string;
  points: DashboardBucket[];
  days: number;
  latest: DashboardSample | undefined;
  coverage?: DashboardCoverage;
}) {
  const daily = days > 1;
  const dailyInterval = daily && isDashboardIntervalMetric(id);
  const values = points.map((point) => {
    const interval = point.intervals?.get(id);
    return {
      start: point.start,
      reported: coverage
        ? dashboardPointContributors(coverage, id, point, dailyInterval)
        : interval?.hours,
      asOf: point.sample?.at,
      value: dailyInterval ? interval?.sum : point.sample?.values[id],
    };
  });
  const max = Math.max(0, ...values.map(({ value }) => value ?? 0));
  const current = latest?.values[id];
  const contributors = latest && coverage?.byHour.get(Date.parse(latest.at))?.[id];
  let chartTitle = "Hourly observations (UTC)";
  if (daily) {
    chartTitle = dailyInterval
      ? "Daily observed sums (UTC)"
      : "Last hourly observation of each day (UTC)";
  }
  const expected = (coverage?.total ?? 1) * (dailyInterval ? 24 : 1);
  const intervalUnit = coverage ? "environment-hours" : "hours";
  const latestCoverage = values.at(-1)?.reported ?? 0;
  const trend = values.map(({ start, value, reported, asOf }) => {
    const period = formatChartTime(start, daily);
    if (value === undefined) return period + ", gap";
    const formatted = period + ", " + metricValue(id, value);
    if (dailyInterval)
      return formatted + ", " + reported + " of " + expected + " " + intervalUnit + " observed";
    if (daily && asOf)
      return (
        formatted +
        ", as of " +
        formatChartTime(Date.parse(asOf), false) +
        (coverage ? ", " + reported + " of " + expected + " environments reported" : "")
      );
    if (coverage) return formatted + ", " + reported + " of " + expected + " environments reported";
    return formatted;
  });
  return (
    <View style={styles.card}>
      <Text style={styles.label}>{metricTitle(id, latest?.at)}</Text>
      <Text style={styles.value}>
        {current === undefined ? "Unavailable" : metricValue(id, current)}
      </Text>
      {coverage && (
        <Text style={styles.label}>
          {contributors ?? 0} of {coverage.total} environments reported
        </Text>
      )}
      {daily && <Text style={styles.label}>{chartTitle}</Text>}
      {dailyInterval && (
        <Text style={styles.label}>
          Latest UTC day · {latestCoverage} of {expected} {intervalUnit} observed
        </Text>
      )}
      <View style={styles.chart} accessible accessibilityLabel={[chartTitle, ...trend].join(". ")}>
        {values.map(({ start, value, reported }) => (
          <View key={start} style={styles.chartSlot}>
            {value !== undefined && (
              <View
                style={[
                  styles.bar,
                  coverage && (reported ?? 0) < expected && styles.partialBar,
                  { height: Math.max(1, (32 * value) / (max || 1)) },
                ]}
              />
            )}
          </View>
        ))}
      </View>
    </View>
  );
}

function formatChartTime(time: number, dateOnly: boolean) {
  const iso = new Date(time).toISOString();
  return dateOnly ? iso.slice(0, 10) : iso.slice(0, 10) + " " + iso.slice(11, 16) + " UTC";
}

const SELECTED = { selected: true };
const CHECKED = { checked: true };
const UNCHECKED = { checked: false };
const PRESSED_WEB = { "aria-pressed": true };
const UNPRESSED_WEB = { "aria-pressed": false };

function webPressedState(selected: boolean) {
  if (!isWeb) return undefined;
  return selected ? PRESSED_WEB : UNPRESSED_WEB;
}
function RangeButton({
  days,
  selected,
  choose,
}: {
  days: number;
  selected: boolean;
  choose: (days: number) => void;
}) {
  const onPress = useCallback(() => choose(days), [choose, days]);
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityState={selected ? SELECTED : undefined}
      {...webPressedState(selected)}
      style={styles.control}
      onPress={onPress}
    >
      <Text style={selected ? styles.action : styles.rangeLabel}>
        {days === 1 ? "24 hours" : days + " days"}
      </Text>
    </PressHighlight>
  );
}
function CardToggle({ id, serverId, visible }: { id: string; serverId: string; visible: boolean }) {
  const onPress = useCallback(() => toggleCard(serverId, id), [serverId, id]);
  return (
    <PressHighlight
      accessibilityRole="checkbox"
      accessibilityState={visible ? CHECKED : UNCHECKED}
      style={styles.card}
      onPress={onPress}
    >
      <Text style={styles.label}>{metricTitle(id)}</Text>
      <Text style={styles.action}>{visible ? "Visible" : "Hidden"}</Text>
    </PressHighlight>
  );
}
function leaveDashboard() {
  if (router.canGoBack()) router.back();
  else router.replace("/");
}
function EnvironmentStatus({ environment }: { environment: DashboardEnvironment }) {
  const { samples, query, availability, label } = environment;
  const latest = getDashboardWindow(samples, 1).latest;
  const { refetch, isFetching, isError, isPending } = query;
  const retry = useCallback(() => void refetch(), [refetch]);
  const stale = latest && Date.now() - Date.parse(latest.at) >= 2 * DASHBOARD_HOUR_MS;
  let status: string | undefined;
  if (query.data?.access === "denied") status = "Dashboard access denied";
  else if (availability !== "available") status = DASHBOARD_AVAILABILITY[availability];
  else if (isError) status = "Could not refresh dashboard data";
  else if (stale) status = "Observation overdue";
  else if (!latest) {
    status = isPending ? "Loading dashboard data..." : "Waiting for first observation";
  }
  return (
    <View style={styles.environment}>
      <Text style={styles.label}>
        {label}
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
      {availability === "available" && isError && (
        <Button variant="outline" style={styles.retry} loading={isFetching} onPress={retry}>
          Retry
        </Button>
      )}
    </View>
  );
}

function CampaignStatuses({
  latest,
  shared,
}: {
  latest?: DashboardSample;
  shared?: ReadonlySet<string>;
}) {
  if (!latest) return null;
  return Object.entries(latest.values).map(([key, value]) => {
    if (value !== 1) return null;
    const campaign = campaignStatus(key);
    if (!campaign || (shared && !shared.has("campaign:" + campaign.id))) return null;
    return (
      <Text key={key} style={styles.label}>
        Campaign {campaign.id} · {campaign.status.replaceAll("_", " ").replaceAll("-", " ")}
      </Text>
    );
  });
}

function MetricSection({
  title,
  scope,
  samples,
  days,
  shared,
  coverage,
  hideNewsletter = false,
}: {
  title: string;
  scope: string;
  samples: readonly DashboardSample[];
  days: number;
  shared?: ReadonlySet<string>;
  coverage?: DashboardCoverage;
  hideNewsletter?: boolean;
}) {
  const compact = useIsCompactFormFactor();
  const [editing, setEditing] = useState(false);
  const toggleEditing = useCallback(() => setEditing((current) => !current), []);
  const hidden = useDashboardPreferences((state) => state.hidden[scope]);
  const { latest, points, keys } = useMemo(
    () => getDashboardWindow(samples, days),
    [samples, days],
  );
  const metrics = keys.filter(
    (key) =>
      !(hideNewsletter && isLegacyNewsletterMetric(key)) &&
      !campaignStatus(key) &&
      (!shared || shared.has(sharedMetricIdentity(key) ?? "")),
  );
  // Keep launch results above the longer repository inventory.
  const isCampaignMetric = (key: string) =>
    key.startsWith("newsletterCampaign") || key.startsWith("miraCampaign");
  metrics.sort((a, b) => Number(isCampaignMetric(b)) - Number(isCampaignMetric(a)));
  const visible = metrics.filter((id) => !hidden?.includes(id));
  return (
    <View style={styles.section}>
      <View style={styles.row}>
        <Text style={styles.heading}>{title}</Text>
        {metrics.length > 0 && (
          <PressHighlight accessibilityRole="button" style={styles.control} onPress={toggleEditing}>
            <Text style={styles.action}>{editing ? "Done" : "Customize"}</Text>
          </PressHighlight>
        )}
      </View>
      {!hideNewsletter && <CampaignStatuses latest={latest} shared={shared} />}
      {visible.some(isDashboardIntervalMetric) && (
        <Text style={styles.label}>
          Hourly changes cover only sessions matched across samples. The first sample and session
          resets can leave gaps.
        </Text>
      )}
      {metrics.length === 0 && !shared && coverage && (
        <Text style={styles.label}>No workflow observations in this range</Text>
      )}
      <View style={compact ? styles.compactGrid : styles.grid}>
        {editing
          ? metrics.map((id) => (
              <CardToggle key={id} id={id} serverId={scope} visible={!hidden?.includes(id)} />
            ))
          : visible.map((id) => (
              <Metric
                key={id}
                id={id}
                points={points}
                days={days}
                latest={latest}
                coverage={coverage}
              />
            ))}
      </View>
    </View>
  );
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
      style={styles.control}
      onPress={onPress}
    >
      <Text style={selected ? styles.action : styles.rangeLabel}>{label}</Text>
    </PressHighlight>
  );
}

function CombinedDashboard({
  environments,
  days,
  newsletterSource,
}: {
  environments: DashboardEnvironment[];
  days: number;
  newsletterSource: NewsletterSource | null;
}) {
  const combined = combineDashboardSources(environments);
  return (
    <>
      {newsletterSource && (
        <NewsletterPortfolio key={newsletterSource.serverId} source={newsletterSource} />
      )}
      {combined.latestObservedAt && (
        <Text style={styles.label}>
          Most recent workflow observation · {new Date(combined.latestObservedAt).toLocaleString()}
        </Text>
      )}
      <MetricSection
        title="Workflow across environments"
        scope="@combined"
        days={days}
        samples={combined.samples}
        coverage={combined.coverage}
      />
      <Text style={styles.label}>
        Workflow totals use observations from the same UTC hour. A project registered in both
        environments counts once in each. Lighter bars show partial environment coverage.
      </Text>
      <View style={styles.section}>
        <Text style={styles.heading}>Environment coverage</Text>
        {environments.map((environment) => (
          <EnvironmentStatus key={environment.serverId} environment={environment} />
        ))}
      </View>
      {environments.map(({ serverId, label, samples }) => {
        const shared = combined.sharedByServer.get(serverId);
        if (!shared || (newsletterSource && [...shared].every(isLegacyNewsletterMetric)))
          return null;
        return (
          <MetricSection
            key={serverId}
            title={"Shared metrics · " + label}
            scope={"@shared:" + serverId}
            days={days}
            samples={samples}
            shared={shared}
            hideNewsletter={Boolean(newsletterSource)}
          />
        );
      })}
    </>
  );
}

function IndividualDashboard({
  environment,
  days,
}: {
  environment: DashboardEnvironment;
  days: number;
}) {
  const { serverId, label, samples } = environment;
  const newsletterSource = getNewsletterSource(toNewsletterEnvironment(environment));
  const latest = getDashboardWindow(samples, days).latest;
  const count = useSessionStore((state) => {
    const session = state.sessions[serverId];
    return session?.hasHydratedWorkspaces ? session.workspaces.size : null;
  });
  const showCount = !latest && count !== null && environment.availability === "unsupported";
  return (
    <>
      <EnvironmentStatus environment={environment} />
      {newsletterSource && (
        <NewsletterPortfolio key={newsletterSource.serverId} source={newsletterSource} />
      )}
      {showCount && (
        <Text style={styles.label}>{count.toLocaleString()} workspaces in this session</Text>
      )}
      <MetricSection
        title={label}
        scope={serverId}
        days={days}
        samples={samples}
        hideNewsletter={Boolean(newsletterSource)}
      />
    </>
  );
}

function ScopedEnvironmentDashboard({
  environment,
  snapshot,
  days,
}: {
  environment: DashboardEnvironment;
  snapshot: HostRuntimeSnapshot;
  days: number;
}) {
  const { serverId } = environment;
  const [selection, setSelection] = useState(UNSCOPED_DASHBOARD);
  const hours = days * 24;
  const client = snapshot.client;
  const online = environment.availability === "available" && Boolean(client);
  useDirectoryDemand(online ? serverId : null);
  const directory = useSessionStore(
    useShallow((state) => {
      const session = state.sessions[serverId];
      if (!session) return undefined;
      const { workspaces, agents, hasHydratedWorkspaces, hasHydratedAgents } = session;
      return { workspaces, agents, hasHydratedWorkspaces, hasHydratedAgents };
    }),
  );
  const ready = dashboardDirectoryReady(directory) && snapshot.agentDirectoryStatus === "ready";
  const effective = useMemo(() => {
    if (online && !ready) return UNSCOPED_DASHBOARD;
    return effectiveDashboardScopeSelection(selection, directory, online);
  }, [selection, directory, online, ready]);
  useEffect(() => {
    if (online && ready && effective !== selection) {
      setSelection((current) => (current === selection ? effective : current));
    }
  }, [online, ready, effective, selection]);
  const chooseWorkspace = useCallback(
    (id: string | null) => {
      if (!online || !ready) return;
      if (id !== null && !isDashboardWorkspaceActive(directory?.workspaces.get(id))) return;
      setSelection({ workspaceId: id, thread: null });
    },
    [directory, online, ready],
  );
  const chooseThread = useCallback(
    (id: string | null) => {
      if (!online || !ready) return;
      const { workspaceId } = effective;
      const agent = id === null ? undefined : directory?.agents.get(id);
      if (id !== null && !isDashboardThreadActive(agent, workspaceId, directory)) return;
      setSelection({
        workspaceId,
        thread: id === null ? null : { id, workspaceId: agent?.workspaceId ?? null },
      });
    },
    [directory, effective, online, ready],
  );
  const scope = dashboardScope(effective.workspaceId, effective.thread?.id ?? null);
  const query = useFetchQuery({
    dataShape: "value",
    queryKey: scopedDashboardHistoryKey(snapshot, scope, hours),
    enabled: online && scope !== null,
    gcTime: 5 * 60_000,
    staleTimeMs: 60_000,
    refetchInterval: 60_000,
    retry: false,
    queryFn: async () => {
      const current = getHostRuntimeStore().getSnapshot(serverId);
      const currentDirectory = useSessionStore.getState().sessions[serverId];
      if (
        !client ||
        !scope ||
        !current ||
        current.client !== client ||
        current.connectionStatus !== "online" ||
        current.authFailureReason ||
        current.authorizationGeneration !== snapshot.authorizationGeneration ||
        current.connectionEpoch !== snapshot.connectionEpoch ||
        current.agentDirectoryStatus !== "ready" ||
        effectiveDashboardScopeSelection(effective, currentDirectory, true) !== effective
      ) {
        throw new Error("The dashboard scope is no longer available.");
      }
      return fetchAuthorizedDashboardHistory(() =>
        client.getDashboardScopedMetrics({ scope, hours }),
      );
    },
  });
  return (
    <>
      <DashboardScopeControls
        directory={directory}
        online={online}
        ready={ready}
        workspaceId={effective.workspaceId}
        threadId={effective.thread?.id ?? null}
        chooseWorkspace={chooseWorkspace}
        chooseThread={chooseThread}
      />
      {scope ? (
        <ScopedMetrics
          query={query}
          online={online}
          days={days}
          preferenceKey={JSON.stringify([environment.serverId, scope.kind, scope.id])}
        />
      ) : (
        <IndividualDashboard environment={environment} days={days} />
      )}
    </>
  );
}

function ScopedMetrics({
  query,
  online,
  days,
  preferenceKey,
}: {
  query: ReturnType<
    typeof useFetchQuery<Awaited<ReturnType<typeof fetchAuthorizedDashboardHistory>>>
  >;
  online: boolean;
  days: number;
  preferenceKey: string;
}) {
  const { data, refetch, isError, isPending, isFetching } = query;
  const retry = useCallback(() => void refetch(), [refetch]);
  const samples = data?.access === "granted" ? data.samples : [];
  let status: string | undefined;
  if (data?.access === "denied") status = "Dashboard access denied";
  else if (!online) status = "Environment offline";
  else if (isError) status = "Could not refresh scoped dashboard data";
  else if (isPending) status = "Loading observations...";
  else if (!samples.length) status = "No observations for this scope and time range";
  const latest = getDashboardWindow(samples, days).latest;
  return (
    <>
      {status && <Text style={styles.label}>{status}</Text>}
      {latest && (
        <Text style={styles.label}>
          Latest scoped observation · {new Date(latest.at).toLocaleString()}
        </Text>
      )}
      {online && isError && (
        <Button variant="outline" onPress={retry} loading={isFetching}>
          Retry
        </Button>
      )}
      {samples.length > 0 && (
        <MetricSection
          title="Scoped observations"
          scope={preferenceKey}
          days={days}
          samples={samples}
        />
      )}
    </>
  );
}

function EnvironmentDetails({
  environment,
  days,
}: {
  environment: DashboardEnvironment;
  days: number;
}) {
  const snapshot = useHostRuntimeSnapshot(environment.serverId);
  const supported = useSessionStore(
    (state) =>
      state.sessions[environment.serverId]?.serverInfo?.features?.dashboardScopedMetrics === true,
  );
  if (
    snapshot &&
    !snapshot.authFailureReason &&
    supported &&
    environment.query.data?.access === "granted"
  ) {
    return (
      <ScopedEnvironmentDashboard
        key={JSON.stringify(dashboardAuthorizationIdentity(snapshot))}
        environment={environment}
        snapshot={snapshot}
        days={days}
      />
    );
  }
  return (
    <>
      {environment.availability === "available" && !supported && (
        <Text style={styles.label}>
          Workspace and thread filters need a newer environment version
        </Text>
      )}
      <IndividualDashboard environment={environment} days={days} />
    </>
  );
}

function DashboardDetails({
  environments,
  newsletterSource,
}: {
  environments: DashboardEnvironment[];
  newsletterSource: NewsletterSource | null;
}) {
  const [selection, setSelection] = useState<string | null>(null);
  const [days, setDays] = useState(1);
  const selected = environments.find(({ serverId }) => serverId === selection);
  const reset = useCallback(() => {
    setSelection(null);
    setDays(1);
  }, []);
  return (
    <View style={styles.details}>
      <View style={styles.range} accessibilityLabel="Dashboard environment">
        <EnvironmentFilter
          value={null}
          label="All environments"
          selected={!selected}
          choose={setSelection}
        />
        {environments.map(({ serverId, label }) => (
          <EnvironmentFilter
            key={serverId}
            value={serverId}
            label={label}
            selected={selected?.serverId === serverId}
            choose={setSelection}
          />
        ))}
      </View>
      <View style={styles.range} accessibilityLabel="Dashboard time range">
        {[1, 7, 30, 90].map((span) => (
          <RangeButton key={span} days={span} selected={days === span} choose={setDays} />
        ))}
      </View>
      {(selected || days !== 1) && (
        <Button variant="ghost" style={styles.retry} onPress={reset}>
          Reset filters
        </Button>
      )}
      {!selected && (
        <Text style={styles.label}>Choose an environment to filter by workspace or thread</Text>
      )}
      {selected ? (
        <EnvironmentDetails key={selected.serverId} environment={selected} days={days} />
      ) : (
        <CombinedDashboard
          environments={environments}
          days={days}
          newsletterSource={newsletterSource}
        />
      )}
    </View>
  );
}

function toNewsletterEnvironment(environment: DashboardEnvironment) {
  const { serverId, label, samples, availability, query } = environment;
  return { serverId, label, samples, online: availability === "available" && !query.isError };
}

function Dashboard() {
  const environments = useDashboardSources(useHosts());
  const newsletterSource = selectNewsletterSource(
    environments.map(toNewsletterEnvironment),
    installationHostServerId(readExecutionInstallation()),
  );
  const [expanded, setExpanded] = useState(false);
  const toggleDetails = useCallback(() => setExpanded((current) => !current), []);
  const disclosure = useMemo(() => ({ expanded }), [expanded]);
  return (
    <PageLayout title="Dashboard" wide onBack={leaveDashboard}>
      {environments.length === 0 ? (
        <Text style={styles.label}>Connect an environment to view its dashboard.</Text>
      ) : (
        <>
          <DashboardOverview environments={environments} newsletterSource={newsletterSource} />
          <Button
            variant="ghost"
            style={styles.detailButton}
            accessibilityState={disclosure}
            onPress={toggleDetails}
          >
            {expanded ? "Hide details and filters" : "Show details and filters"}
          </Button>
          {expanded && (
            <DashboardDetails environments={environments} newsletterSource={newsletterSource} />
          )}
        </>
      )}
    </PageLayout>
  );
}
export default function DashboardRoute() {
  return (
    <HostRouteBootstrapBoundary>
      <Dashboard />
    </HostRouteBootstrapBoundary>
  );
}
const styles = StyleSheet.create((theme) => ({
  details: { gap: theme.spacing[3] },
  detailButton: { alignSelf: "flex-start", marginVertical: theme.spacing[3] },
  range: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
  rangeLabel: { color: theme.colors.foregroundMuted, padding: theme.spacing[2] },
  control: { minHeight: 44, justifyContent: "center" },
  environment: { gap: theme.spacing[1] },
  section: { gap: theme.spacing[3], paddingBottom: theme.spacing[6] },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
  compactGrid: { gap: theme.spacing[2] },
  card: {
    flexGrow: 1,
    flexBasis: { xs: "auto", md: 180 },
    minWidth: 0,
    padding: theme.spacing[4],
    gap: theme.spacing[2],
    backgroundColor: theme.colors.surface2,
    borderRadius: 8,
  },
  heading: { color: theme.colors.foreground, fontSize: theme.fontSize.lg, flexShrink: 1 },
  value: { color: theme.colors.foreground, fontSize: 28, fontVariant: ["tabular-nums"] },
  action: { color: theme.colors.foreground, padding: theme.spacing[2] },
  label: { color: theme.colors.foregroundMuted },
  chart: { height: 32, alignItems: "flex-end", flexDirection: "row" },
  chartSlot: { flex: 1, alignItems: "center" },
  bar: { width: "75%", backgroundColor: theme.colors.foregroundMuted },
  partialBar: { opacity: 0.45 },
  retry: { alignSelf: "flex-start" },
}));
