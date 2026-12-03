import { useCallback } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { SettingsCard, SettingsRow } from "@/components/settings";
import { Button } from "@/components/ui/button";
import type { ProjectFactoryState } from "@/components/sidebar/factory-state";
import { factoryScopeKey, type FactoryScopeEntry } from "../all-factories-model";
import type { FactoryLeanView } from "../../../../../../plugins/factory/shared/lean";
import { ColumnChart, Panel } from "../overview-kit";
import { FactoryOwnerAnswerPanel } from "../owner-answer-panel";
import { LeanReleases } from "../releases";
import type { FactoryInvoke } from "../queue";
import { useLeanActivity, useLeanFactoryReads } from "./lean-factory-queries";
import { leanHealthAlerts, leanMachineName } from "./lean-model";
import { advertisesPrivateFollowUps, LeanPrivateFollowUps } from "./private-follow-ups";

export function LeanFactoryOverview({
  serverId,
  projectId,
  name,
  state,
  invoke,
  active,
}: {
  serverId: string;
  projectId: string;
  name: string | undefined;
  state: ProjectFactoryState;
  invoke: FactoryInvoke;
  active: boolean;
}) {
  const { t } = useTranslation();
  const scope = { serverId, projectId, invoke, enabled: active };
  const { status, view } = useLeanFactoryReads({ ...scope, polling: active });
  const alerts = leanHealthAlerts(status.data ?? null, view.data ?? null);
  const machines = view.data?.machines ?? [];
  const issues = status.data?.issues ?? view.data?.inFlight ?? [];
  const deliveries = view.data?.deliveryQueue ?? [];
  const ownerEntry: FactoryScopeEntry = {
    key: factoryScopeKey(serverId, projectId),
    serverId,
    projectId,
    name: name ?? projectId,
    hostLabel: null,
    state,
    status: state.state,
    drain: state.drain ?? null,
    issues: null,
  };
  return (
    <View style={styles.page} testID="factory-lean-overview">
      <FactoryOwnerAnswerPanel entries={[ownerEntry]} />
      <LeanPrivateFollowUps
        key={factoryScopeKey(serverId, projectId)}
        serverId={serverId}
        projectId={projectId}
        available={advertisesPrivateFollowUps(view.data)}
      />
      {status.error ? (
        <LeanReadError message={status.error.message} retry={status.refetch} />
      ) : null}
      {view.error ? <LeanReadError message={view.error.message} retry={view.refetch} /> : null}
      {issues.length ? (
        <Panel title={t("projectFactory.lean.issues")}>
          <SettingsCard>
            {issues.map((issue) => (
              <SettingsRow
                key={issue.issue}
                label={t("sidebar.factoryCard.issue", { number: issue.issue, title: issue.title })}
                hint={
                  issue.waitingOn ??
                  t(`projectFactory.lean.stages.${issue.stage}`, {
                    defaultValue: issue.stage,
                  })
                }
              />
            ))}
          </SettingsCard>
        </Panel>
      ) : null}
      <BetaChart view={view.data} />
      <LeanReleases serverId={serverId} projectId={projectId} invoke={invoke} />
      {deliveries.length ? (
        <Panel title={t("projectFactory.lean.deliveries")}>
          <SettingsCard>
            {deliveries.map((run) => (
              <SettingsRow
                key={run.jobId}
                label={t(`projectFactory.lean.deliveryKinds.${run.kind}`, {
                  defaultValue: run.kind,
                })}
                hint={[
                  run.version,
                  run.waitingOn ??
                    t(`projectFactory.lean.deliveryStates.${run.state}`, {
                      defaultValue: run.state,
                    }),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              />
            ))}
          </SettingsCard>
        </Panel>
      ) : null}
      {alerts.length || machines.length ? (
        <Panel title={t("projectFactory.lean.health")}>
          <SettingsCard>
            {alerts.map((alert) => (
              <SettingsRow key={alert} label={alert} />
            ))}
            {machines.map((machine) => (
              <SettingsRow
                key={machine.installation}
                label={leanMachineName(machine.installation, machines)}
                hint={t("projectFactory.lean.machine", {
                  freshness: t(`projectFactory.lean.freshness.${machine.freshness}`, {
                    defaultValue: machine.freshness,
                  }),
                  open: machine.runnersOpen,
                  max: machine.runnersMax,
                })}
              />
            ))}
          </SettingsCard>
        </Panel>
      ) : null}
      <LeanActivityPanel {...scope} />
    </View>
  );
}

function BetaChart({ view }: { view?: FactoryLeanView | null }) {
  const { t } = useTranslation();
  const recentBetas = view?.betas?.slice(0, 8).toReversed() ?? [];
  if (!recentBetas.length) return null;
  return (
    <Panel title={t("projectFactory.lean.prsPerBeta")}>
      <ColumnChart
        values={recentBetas.map((beta) => new Set(beta.contents.map((item) => item.pr)).size)}
        labels={recentBetas.map((beta) => beta.version)}
        accessibilityLabel={t("projectFactory.lean.prsPerBeta")}
      />
    </Panel>
  );
}

function LeanActivityPanel(scope: Parameters<typeof useLeanActivity>[0]) {
  const { t } = useTranslation();
  const activity = useLeanActivity(scope);
  if (activity.error) {
    return <LeanReadError message={activity.error.message} retry={activity.refetch} />;
  }
  if (!activity.data?.entries.length) return null;
  return (
    <Panel title={t("projectFactory.lean.activity")}>
      <SettingsCard>
        {activity.data.entries.map((entry) => (
          <SettingsRow key={entry.id} label={entry.text} />
        ))}
      </SettingsCard>
    </Panel>
  );
}

export function LeanReadError({ message, retry }: { message: string; retry: () => unknown }) {
  const { t } = useTranslation();
  const reload = useCallback(() => void retry(), [retry]);
  return (
    <View>
      <Text style={styles.error} accessibilityRole="alert">
        {message}
      </Text>
      <Button variant="outline" onPress={reload}>
        {t("common.actions.retry")}
      </Button>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: { gap: theme.spacing[3] },
  error: { color: theme.colors.statusDanger, fontSize: theme.fontSize.sm },
}));
