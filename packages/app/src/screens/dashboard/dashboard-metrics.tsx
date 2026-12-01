import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ChevronRight } from "lucide-react-native";
import type { DashboardSample } from "@getpaseo/protocol/messages";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useIsCompactFormFactor } from "@/constants/layout";
import type { Theme } from "@/styles/theme";
import { useRelativeTimeTick } from "@/usage/use-relative-time-tick";
import { campaignStatus, type DashboardCoverage } from "./combined";
import { getDashboardWindow, isDashboardIntervalMetric } from "./history";
import { metricTitle, metricValue } from "./metric-format";
import { MetricTrend, metricCoverage, type DashboardMetricWindow } from "./metric-trend";
import { NewsletterPortfolio } from "./newsletter-portfolio";
import { isLegacyNewsletterMetric, type NewsletterSource } from "./newsletter";
import {
  dashboardCost,
  groupDashboardMetrics,
  NEWSLETTER_PROJECT,
  type DashboardRange,
} from "./projects";

const ThemedChevron = withUnistyles(ChevronRight, (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
}));

/** One sample history whose metrics appear on the dashboard. */
export interface DashboardMetricSource {
  id: string;
  label: string;
  samples: readonly DashboardSample[];
  coverage?: DashboardCoverage;
  /** Keys this source contributes; every key when absent. */
  includes?: (key: string) => boolean;
}

interface MetricEntry {
  id: string;
  key: string;
  title: string;
  window: DashboardMetricWindow;
}

interface ProjectEntry {
  name: string;
  metrics: MetricEntry[];
}

const SELECTED = { selected: true };
const EXPANDED = { expanded: true };
const COLLAPSED = { expanded: false };

function currentValue(metric: MetricEntry) {
  const value = metric.window.latest?.values[metric.key];
  return value === undefined ? "Unavailable" : metricValue(metric.key, value);
}

function useMetricEntries(
  sources: readonly DashboardMetricSource[],
  days: number,
  hideNewsletter: boolean,
) {
  return useMemo(() => {
    const entries: MetricEntry[] = [];
    const seen = new Map<string, number>();
    for (const source of sources) {
      const { latest, points, keys } = getDashboardWindow(source.samples, days);
      const window = { latest, points, days, coverage: source.coverage };
      for (const key of keys) {
        if (campaignStatus(key) || (source.includes && !source.includes(key))) continue;
        if (hideNewsletter && isLegacyNewsletterMetric(key)) continue;
        seen.set(key, (seen.get(key) ?? 0) + 1);
        entries.push({
          id: source.id + "\n" + key,
          key,
          title: metricTitle(key, latest?.at),
          window,
        });
      }
    }
    // Name the environment only when two environments report the same key separately.
    for (const entry of entries) {
      if ((seen.get(entry.key) ?? 0) < 2) continue;
      const label = sources.find(({ id }) => entry.id.startsWith(id + "\n"))?.label;
      if (label) entry.title += " · " + label;
    }
    return entries;
  }, [sources, days, hideNewsletter]);
}

function groupEntries(entries: readonly MetricEntry[], include: readonly string[]): ProjectEntry[] {
  const byKey = new Map<string, MetricEntry[]>();
  for (const entry of entries) byKey.set(entry.key, [...(byKey.get(entry.key) ?? []), entry]);
  return groupDashboardMetrics([...byKey.keys()], include).map(({ name, keys }) => ({
    name,
    metrics: keys.flatMap((key) => byKey.get(key) ?? []),
  }));
}

export function DashboardSectionHeading({
  title,
  detail,
  children,
}: {
  title: string;
  detail?: string;
  children?: ReactNode;
}) {
  return (
    <View style={styles.sectionHeading}>
      <Text style={styles.sectionTitle} accessibilityRole="header">
        {title}
      </Text>
      {detail && <Text style={styles.muted}>{detail}</Text>}
      <View style={styles.spacer} />
      {children}
    </View>
  );
}

function Vital({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.vital}>
      <Text style={styles.vitalLabel}>{label}</Text>
      <Text style={value === "Unavailable" ? styles.vitalUnavailable : styles.vitalValue}>
        {value}
      </Text>
    </View>
  );
}

function Vitals({
  samples,
  range,
  eligible,
}: {
  samples: readonly DashboardSample[];
  range: DashboardRange;
  eligible: number | undefined;
}) {
  const now = useRelativeTimeTick({ enabled: true });
  const latest = getDashboardWindow(samples, 1).latest?.values;
  const cost = dashboardCost(samples, range, now);
  const format = (key: string, value: number | undefined) =>
    value === undefined ? "Unavailable" : metricValue(key, value);
  const projectKey = latest?.projects === undefined ? "projectRegistrations" : "projects";
  return (
    <View style={styles.vitals} accessibilityLabel="Installation vitals">
      <Vital label={metricTitle(projectKey)} value={format(projectKey, latest?.[projectKey])} />
      <Vital label={metricTitle("workspaces")} value={format("workspaces", latest?.workspaces)} />
      <Vital label={metricTitle("reporting")} value={format("reporting", latest?.reporting)} />
      <Vital label={cost.label} value={format("apiUsd", cost.value)} />
      {eligible !== undefined && (
        <Vital label="Eligible newsletter subscribers" value={eligible.toLocaleString()} />
      )}
    </View>
  );
}

function Hero({
  project,
  newsletterEligible,
  focused,
  dimmed,
  focus,
}: {
  project: ProjectEntry;
  newsletterEligible: number | undefined;
  focused: boolean;
  dimmed: boolean;
  focus: (name: string) => void;
}) {
  const onPress = useCallback(() => focus(project.name), [focus, project.name]);
  const primary = project.metrics[0];
  const portfolioPrimary = !primary && newsletterEligible !== undefined;
  let value = "Unavailable";
  if (primary) value = currentValue(primary);
  else if (portfolioPrimary) value = newsletterEligible.toLocaleString();
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityState={focused ? SELECTED : undefined}
      accessibilityLabel={"Focus " + project.name}
      style={[styles.hero, dimmed && styles.dimmed]}
      onPress={onPress}
    >
      <Text style={value === "Unavailable" ? styles.heroUnavailable : styles.heroValue}>
        {value}
      </Text>
      <Text style={focused ? styles.heroNameFocused : styles.heroName} numberOfLines={1}>
        {project.name}
      </Text>
      <Text style={styles.muted} numberOfLines={2}>
        {primary?.title ?? "Eligible newsletter subscribers"}
      </Text>
      {primary && <MetricTrend id={primary.key} window={primary.window} height={20} />}
    </PressHighlight>
  );
}

function MetricRow({ metric, primary }: { metric: MetricEntry; primary: boolean }) {
  const compact = useIsCompactFormFactor();
  const coverage = metricCoverage(metric.key, metric.window);
  const value = currentValue(metric);
  return (
    <View style={compact ? styles.metricRowCompact : styles.metricRow}>
      <View style={styles.metricName}>
        <Text style={primary ? styles.text : styles.muted}>
          {metric.title}
          {primary ? "  · primary" : ""}
        </Text>
        {coverage && <Text style={styles.small}>{coverage}</Text>}
      </View>
      <Text style={value === "Unavailable" ? styles.unavailable : styles.value}>{value}</Text>
      <View style={styles.trend}>
        <MetricTrend id={metric.key} window={metric.window} />
      </View>
    </View>
  );
}

function CampaignStatuses({ samples }: { samples: readonly DashboardSample[] }) {
  const latest = getDashboardWindow(samples, 1).latest;
  if (!latest) return null;
  return Object.entries(latest.values).map(([key, value]) => {
    const campaign = value === 1 ? campaignStatus(key) : undefined;
    if (!campaign) return null;
    return (
      <Text key={key} style={styles.muted}>
        Campaign {campaign.id} · {campaign.status.replaceAll("_", " ").replaceAll("-", " ")}
      </Text>
    );
  });
}

function ProjectRow({
  project,
  open,
  toggle,
  children,
}: {
  project: ProjectEntry;
  open: boolean;
  toggle: (name: string) => void;
  children: ReactNode;
}) {
  const compact = useIsCompactFormFactor();
  const onPress = useCallback(() => toggle(project.name), [toggle, project.name]);
  const primary = project.metrics[0];
  const count = project.metrics.length;
  return (
    <View style={styles.project}>
      <PressHighlight
        accessibilityRole="button"
        accessibilityState={open ? EXPANDED : COLLAPSED}
        style={compact ? styles.projectHeaderCompact : styles.projectHeader}
        onPress={onPress}
      >
        <View style={styles.projectName}>
          <View style={open ? styles.chevronOpen : undefined}>
            <ThemedChevron size={16} />
          </View>
          <Text style={styles.projectTitle} numberOfLines={1}>
            {project.name}
          </Text>
          <Text style={styles.small}>
            {count} metric{count === 1 ? "" : "s"}
          </Text>
        </View>
        {primary && <Text style={styles.value}>{currentValue(primary)}</Text>}
        {primary && (
          <View style={styles.trend}>
            <MetricTrend id={primary.key} window={primary.window} />
          </View>
        )}
      </PressHighlight>
      {open && <View style={styles.projectBody}>{children}</View>}
    </View>
  );
}

export interface DashboardMetricsProps {
  sources: readonly DashboardMetricSource[];
  /** The installation-wide samples behind the vitals strip. */
  vitalSamples: readonly DashboardSample[];
  days: number;
  range: DashboardRange;
  project: string | null;
  setProject: (project: string | null) => void;
  query: string;
  newsletterSource: NewsletterSource | null;
  /** Shown under the accordion, such as workflow coverage notes. */
  footnote?: string;
}

/** Vitals, the per-project numerals and the project accordion for one set of sources. */
export function DashboardMetrics({
  sources,
  vitalSamples,
  days,
  range,
  project,
  setProject,
  query,
  newsletterSource,
  footnote,
}: DashboardMetricsProps) {
  const entries = useMetricEntries(sources, days, Boolean(newsletterSource));
  const projects = useMemo(
    () => groupEntries(entries, newsletterSource ? [NEWSLETTER_PROJECT] : []),
    [entries, newsletterSource],
  );
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = useCallback(
    (name: string) =>
      setOpen((current) => {
        const next = new Set(current);
        if (!next.delete(name)) next.add(name);
        return next;
      }),
    [],
  );
  const focus = useCallback(
    (name: string) => setProject(project === name ? null : name),
    [project, setProject],
  );
  const needle = query.trim().toLowerCase();
  const visible = projects
    .filter(({ name }) => !project || name === project)
    .map(({ name, metrics }) => ({
      name,
      metrics: needle
        ? metrics.filter(({ title }) => title.toLowerCase().includes(needle))
        : metrics,
    }))
    .filter((entry) => entry.metrics.length > 0 || (!needle && entry.name === NEWSLETTER_PROJECT));
  const allOpen = visible.length > 0 && visible.every(({ name }) => open.has(name));
  const toggleAll = useCallback(
    () => setOpen(allOpen ? new Set() : new Set(visible.map(({ name }) => name))),
    [allOpen, visible],
  );
  const eligible = newsletterSource?.portfolio.audience?.eligible;
  const intervalNote = entries.some(({ key }) => isDashboardIntervalMetric(key));
  return (
    <View style={styles.metrics}>
      <Vitals
        samples={vitalSamples}
        range={range}
        eligible={eligible ?? getDashboardWindow(vitalSamples, 1).latest?.values.newsletterEligible}
      />
      <DashboardSectionHeading
        title="Projects"
        detail={visible.length + " of " + projects.length + " shown"}
      />
      {projects.length === 0 && <Text style={styles.muted}>No observations in this range</Text>}
      <View style={styles.heroes}>
        {projects.map((entry) => (
          <Hero
            key={entry.name}
            project={entry}
            newsletterEligible={entry.name === NEWSLETTER_PROJECT ? eligible : undefined}
            focused={project === entry.name}
            dimmed={!visible.some(({ name }) => name === entry.name)}
            focus={focus}
          />
        ))}
      </View>
      <DashboardSectionHeading title="Metrics by project">
        {visible.length > 0 && (
          <PressHighlight accessibilityRole="button" style={styles.control} onPress={toggleAll}>
            <Text style={styles.action}>{allOpen ? "Collapse all" : "Expand all"}</Text>
          </PressHighlight>
        )}
      </DashboardSectionHeading>
      {visible.length === 0 && projects.length > 0 && (
        <Text style={styles.muted}>No metrics match these filters.</Text>
      )}
      <View>
        {visible.map((entry) => (
          <ProjectRow
            key={entry.name}
            project={entry}
            open={open.has(entry.name) || Boolean(needle)}
            toggle={toggle}
          >
            {entry.metrics.map((metric, index) => (
              <MetricRow key={metric.id} metric={metric} primary={index === 0} />
            ))}
            {entry.name === NEWSLETTER_PROJECT &&
              (newsletterSource ? (
                <NewsletterPortfolio key={newsletterSource.serverId} source={newsletterSource} />
              ) : (
                sources.map((source) => (
                  <CampaignStatuses key={source.id} samples={source.samples} />
                ))
              ))}
          </ProjectRow>
        ))}
      </View>
      {intervalNote && (
        <Text style={styles.small}>
          Hourly cost and token changes cover only sessions matched across samples. The first sample
          and session resets can leave gaps.
        </Text>
      )}
      {footnote && <Text style={styles.small}>{footnote}</Text>}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  metrics: { gap: theme.spacing[3] },
  sectionHeading: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: theme.spacing[3],
    marginTop: theme.spacing[6],
    paddingBottom: theme.spacing[2],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
    minHeight: 44,
  },
  sectionTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize["2xl"],
    fontWeight: theme.fontWeight.normal,
  },
  spacer: { flexGrow: 1 },
  vitals: {
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: theme.spacing[6],
    rowGap: theme.spacing[3],
    paddingVertical: theme.spacing[3],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  vital: { flexGrow: 1, flexBasis: 150, minWidth: 0, gap: theme.spacing[1] },
  vitalLabel: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  vitalValue: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize["3xl"],
    fontVariant: ["tabular-nums"],
  },
  vitalUnavailable: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.lg },
  heroes: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[6] },
  hero: {
    flexGrow: 1,
    flexBasis: 150,
    maxWidth: 260,
    minWidth: 0,
    gap: theme.spacing[1],
    paddingVertical: theme.spacing[2],
  },
  dimmed: { opacity: 0.35 },
  heroValue: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize["4xl"],
    fontWeight: theme.fontWeight.normal,
    fontVariant: ["tabular-nums"],
  },
  heroUnavailable: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.lg },
  heroName: { color: theme.colors.foreground },
  heroNameFocused: { color: theme.colors.accent },
  control: { minHeight: 44, justifyContent: "center" },
  action: { color: theme.colors.foreground, padding: theme.spacing[2] },
  project: { borderBottomWidth: 1, borderBottomColor: theme.colors.border },
  projectHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    minHeight: 44,
    paddingVertical: theme.spacing[2],
  },
  projectHeaderCompact: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: theme.spacing[3],
    rowGap: theme.spacing[1],
    minHeight: 44,
    paddingVertical: theme.spacing[2],
  },
  projectName: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 200,
    minWidth: 0,
  },
  chevronOpen: { transform: [{ rotate: "90deg" }] },
  projectTitle: { color: theme.colors.foreground, fontSize: theme.fontSize.lg, flexShrink: 1 },
  projectBody: {
    paddingLeft: theme.spacing[6],
    paddingBottom: theme.spacing[3],
    gap: theme.spacing[1],
  },
  metricRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderTopWidth: 1,
    borderTopColor: theme.colors.divider,
  },
  metricRowCompact: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: theme.spacing[3],
    rowGap: theme.spacing[1],
    paddingVertical: theme.spacing[2],
    borderTopWidth: 1,
    borderTopColor: theme.colors.divider,
  },
  metricName: { flexGrow: 1, flexShrink: 1, flexBasis: 220, minWidth: 0, gap: 2 },
  trend: { width: 120 },
  text: { color: theme.colors.foreground },
  value: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.lg,
    fontVariant: ["tabular-nums"],
    minWidth: 90,
  },
  unavailable: { color: theme.colors.foregroundMuted, fontStyle: "italic", minWidth: 90 },
  muted: { color: theme.colors.foregroundMuted },
  small: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
