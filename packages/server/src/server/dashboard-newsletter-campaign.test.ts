import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { collectNewsletterCampaign } from "./dashboard-newsletter-campaign.js";

async function createSettings() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "paseo-brevo-campaign-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const apiKeyFile = path.join(dir, "key");
  await writeFile(apiKeyFile, "fake-credential\n", { mode: 0o600 });
  return { campaignId: 42, apiKeyFile };
}

test("requests only the configured campaign and returns only available aggregate fields", async () => {
  const settings = await createSettings();
  const controller = new AbortController();
  const result = await collectNewsletterCampaign(settings, controller.signal, async (url, init) => {
    expect(String(url)).toBe(
      "https://api.brevo.com/v3/emailCampaigns/42?statistics=globalStats&excludeHtmlContent=true",
    );
    expect(init).toMatchObject({
      method: "GET",
      headers: { "api-key": "fake-credential" },
      redirect: "error",
    });
    return Response.json({
      id: 42,
      status: "sent",
      htmlContent: "private campaign content",
      sender: { email: "private@example.invalid" },
      statistics: {
        globalStats: {
          sent: 101,
          delivered: 100,
          clickers: 19,
          uniqueClicks: 12,
          complaints: 2,
          unsubscriptions: 0,
          hardBounces: 1,
          softBounces: null,
          uniqueViews: 36,
          viewed: 70,
        },
        campaignStats: [{ softBounces: 9 }],
      },
    });
  });
  expect(result).toEqual({
    "newsletterCampaignStatus:42:sent": 1,
    "newsletterCampaignSent:42": 101,
    "newsletterCampaignDelivered:42": 100,
    "newsletterCampaignClickers:42": 19,
    "newsletterCampaignUniqueClicks:42": 12,
    "newsletterCampaignComplaints:42": 2,
    "newsletterCampaignUnsubscribes:42": 0,
    "newsletterCampaignHardBounces:42": 1,
    "newsletterCampaignUniqueOpens:42": 36,
  });
});

test("keeps campaign status when aggregate results are unavailable", async () => {
  const settings = await createSettings();
  const result = await collectNewsletterCampaign(settings, new AbortController().signal, async () =>
    Response.json({ id: 42, status: "queued" }),
  );
  expect(result).toEqual({ "newsletterCampaignStatus:42:queued": 1 });
});

test("refuses a report belonging to a different campaign", async () => {
  const settings = await createSettings();
  await expect(
    collectNewsletterCampaign(settings, new AbortController().signal, async () =>
      Response.json({ id: 43, status: "sent", statistics: { globalStats: { delivered: 1 } } }),
    ),
  ).rejects.toThrow("Brevo returned a different campaign");
});
