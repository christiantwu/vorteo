### Improvements

- The installation dashboard can collect aggregate delivery and engagement metrics for a configured Brevo campaign. Missing metrics appear as gaps.

## Maintenance review

Configure `newsletterCampaign.campaignId` and `newsletterCampaign.apiKeyFile` in the collecting daemon's private `dashboard/sources.json`. The reader uses Brevo's single campaign report with global statistics and excludes HTML content. Only recognized status and aggregate counts are saved in dashboard history.
