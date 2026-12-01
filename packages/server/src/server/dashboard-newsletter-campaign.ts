import { readFile } from "node:fs/promises";
import { z } from "zod";

const campaignStatus = z.enum([
  "draft",
  "sent",
  "archive",
  "queued",
  "suspended",
  "in_process",
  "in_review",
  "cancelling",
  "cancelled",
]);
const count = z.number().int().nonnegative();
const campaignReport = z.object({
  id: z.number().int().positive(),
  status: campaignStatus,
  statistics: z.object({ globalStats: z.record(z.string(), z.unknown()).nullish() }).nullish(),
});
const campaignMetrics = {
  sent: "newsletterCampaignSent",
  delivered: "newsletterCampaignDelivered",
  clickers: "newsletterCampaignClickers",
  uniqueClicks: "newsletterCampaignUniqueClicks",
  complaints: "newsletterCampaignComplaints",
  unsubscriptions: "newsletterCampaignUnsubscribes",
  hardBounces: "newsletterCampaignHardBounces",
  softBounces: "newsletterCampaignSoftBounces",
  uniqueViews: "newsletterCampaignUniqueOpens",
} as const;

interface NewsletterCampaignSettings {
  campaignId: number;
  apiKeyFile: string;
}

export async function collectNewsletterCampaign(
  settings: NewsletterCampaignSettings,
  signal: AbortSignal,
  fetchReport = fetch,
): Promise<Record<string, number>> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
  const key = (await readFile(settings.apiKeyFile, { encoding: "utf8", signal: deadline })).trim();
  if (!key) throw new Error("Brevo campaign credential is empty");
  const { campaignId } = settings;
  const endpoint = new URL(`https://api.brevo.com/v3/emailCampaigns/${campaignId}`);
  endpoint.searchParams.set("statistics", "globalStats");
  endpoint.searchParams.set("excludeHtmlContent", "true");
  const response = await fetchReport(endpoint, {
    method: "GET",
    headers: { "api-key": key },
    signal: deadline,
    redirect: "error",
  });
  if (!response.ok) throw new Error("Brevo campaign read failed");
  const report = campaignReport.parse(await response.json());
  if (report.id !== campaignId) throw new Error("Brevo returned a different campaign");

  const values: Record<string, number> = {
    [`newsletterCampaignStatus:${campaignId}:${report.status}`]: 1,
  };
  const stats = report.statistics?.globalStats;
  if (!stats) return values;
  for (const [field, metric] of Object.entries(campaignMetrics)) {
    const observed = count.safeParse(stats[field]);
    if (observed.success) values[`${metric}:${campaignId}`] = observed.data;
  }
  return values;
}
