import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useRelativeTimeTick } from "@/usage/use-relative-time-tick";
import { getDashboardOverview } from "./overview";
import type { DashboardEnvironment } from "./use-dashboard";
import {
  formatNewsletterClickRate,
  isNewsletterCampaignSent,
  newsletterCampaigns,
  newsletterClickRate,
  newsletterObservationLabel,
  newsletterReportsThrough,
  newsletterStat,
  type NewsletterSource,
} from "./newsletter";

function SummaryMetric({
  label,
  value,
  detail,
  dollars = false,
}: {
  label: string;
  value?: number;
  detail?: string;
  dollars?: boolean;
}) {
  const format: Intl.NumberFormatOptions = dollars
    ? { style: "currency", currency: "USD" }
    : { maximumFractionDigits: 0 };
  return (
    <View style={styles.card}>
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.value}>
        {value === undefined ? "Unavailable" : value.toLocaleString(undefined, format)}
      </Text>
      {detail && <Text style={styles.label}>{detail}</Text>}
    </View>
  );
}

function partialCount(observed: number, expected: number, unit: string): string | undefined {
  if (expected === 0 || observed >= expected) return undefined;
  return observed + " of " + expected + " " + unit;
}

function playTitle(key: string): string {
  if (key.startsWith("miraCampaignPlayers:")) return "Distinct tagged player IDs today (UTC)";
  if (key.startsWith("miraCampaignJoins:")) return "Tagged Mira joined sessions today (UTC)";
  return "Mira active players today (UTC)";
}

function datasetDetail(source: string, key: string): string {
  const index = key.indexOf(":");
  return index < 0 ? source : source + " · " + key.slice(index + 1);
}

function NewsletterHeadline({ source, now }: { source: NewsletterSource; now: number }) {
  const sent = newsletterCampaigns(source.portfolio).filter(isNewsletterCampaignSent);
  const delivered = newsletterStat(sent, "delivered");
  const rate = newsletterClickRate(sent);
  return (
    <SummaryMetric
      label="Newsletter delivered · All sent campaigns"
      value={sent.length === 0 && source.portfolio.observedAt ? 0 : delivered.value}
      detail={[
        source.label,
        (source.portfolio.observedAt || sent.length > 0) && sent.length + " sent campaigns",
        partialCount(delivered.observed, sent.length, "campaigns reporting deliveries"),
        "Unique click rate " + formatNewsletterClickRate(rate.value),
        partialCount(rate.observed, sent.length, "campaigns reporting click rate"),
        newsletterObservationLabel(
          newsletterReportsThrough(sent) ?? source.observedAt,
          source.online,
          now,
        ),
      ]
        .filter(Boolean)
        .join(" · ")}
    />
  );
}

export function DashboardOverview({
  environments,
  newsletterSource,
}: {
  environments: DashboardEnvironment[];
  newsletterSource: NewsletterSource | null;
}) {
  const now = useRelativeTimeTick({ enabled: true });
  const overview = getDashboardOverview(
    environments.map(({ serverId, label, samples, availability, query }) => ({
      serverId,
      label,
      samples,
      online: availability === "available" && !query.isError,
    })),
    now,
  );
  const { workspaces, cost, closures, blocked, newsletter, play } = overview;
  return (
    <View style={styles.overview}>
      {overview.freshEnvironments < overview.totalEnvironments && (
        <Text style={styles.label}>
          Partial coverage · {overview.freshEnvironments} of {overview.totalEnvironments}{" "}
          environments have fresh observations
        </Text>
      )}
      <View style={styles.grid}>
        <SummaryMetric
          label="Active workspaces"
          value={workspaces.value}
          detail={partialCount(
            workspaces.observed,
            workspaces.expected,
            "environments in the latest hour",
          )}
        />
        <SummaryMetric
          label="Modeled API-equivalent cost today (UTC)"
          value={cost.value}
          dollars
          detail={partialCount(cost.observed, cost.expected, "environment-hours observed")}
        />
        <SummaryMetric
          label="Verified Factory closures today (UTC)"
          value={closures.value}
          detail={partialCount(closures.observed, closures.expected, "repositories reporting")}
        />
        <SummaryMetric
          label="Blocked Factory tickets"
          value={blocked.value}
          detail={partialCount(blocked.observed, blocked.expected, "repositories reporting")}
        />
        {newsletterSource && <NewsletterHeadline source={newsletterSource} now={now} />}
        {!newsletterSource && newsletter && (
          <SummaryMetric
            label="Newsletter delivered"
            value={newsletter.value}
            detail={"Campaign " + newsletter.key.split(":")[1] + " · " + newsletter.source}
          />
        )}
        {play && (
          <SummaryMetric
            label={playTitle(play.key)}
            value={play.value}
            detail={datasetDetail(play.source, play.key)}
          />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  overview: { gap: theme.spacing[3] },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
  card: {
    flexBasis: 140,
    flexGrow: 1,
    gap: theme.spacing[1],
    padding: theme.spacing[3],
    backgroundColor: theme.colors.surface2,
    borderRadius: 8,
  },
  label: { color: theme.colors.foregroundMuted },
  value: {
    fontSize: theme.fontSize.lg,
    color: theme.colors.foreground,
    fontVariant: ["tabular-nums"],
  },
}));
