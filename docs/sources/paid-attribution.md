# Campaign return reporting (optional, Singular)

`npm run singular-paid` reads Singular's **combined** campaign report. It asks for `adn_cost`, `custom_installs`, clicks, campaign ID and seven-day cohort revenue. It writes `sites/<site>/research/singular-paid-<window>.md` and a snapshot in `sites/<site>/singular-paid-snapshots/`. The free suite runs it before the cross-source `attribution` report, and skips both unless `SINGULAR_API_KEY` is set.

Brewline (the example brand: home espresso machines and a companion app, `brewline.example`) is used for every example below. The Singular app name comes from `analytics.attribution.singularAppName` in the site config and falls back to the site's display name.

```sh
npm run singular-paid -- --site example-site --start 2026-09-17 --end 2026-09-27
```

## Keep the windows aligned

For a paid test, keep the ad-platform export and the backend export on the **same acquisition window**. The report never assigns sitewide signups to a campaign by traffic share.

```sh
npm run singular-paid -- --site example-site --start YYYY-MM-DD --end YYYY-MM-DD \
  --platform-csv /path/to/platform-campaigns.csv \
  --backend-csv /path/to/backend-clean-campaigns.csv
```

- **Platform CSV**: `source,campaign_id,cost`. `cost` must be in Singular's account reporting currency, and each source/campaign ID pair must be unique.
- **Backend CSV**: the command writes a dated `research/backend-clean-campaigns-<window>.sql` beside the report, filled in from the template at `intelligence/sql/backend-clean-campaigns.sql`. Adapt the table and column names in the template to your own database once, then run the dated file in your SQL editor. It must return only aggregates: `source,campaign_id,users,clean_users,missing_install_at`. Keep raw user rows and service credentials out of this repo.

The report flags unmatched campaign IDs, spend differences above 5%, and backend cohorts whose install date was absent.

## Tag the landing URLs

Website ad landing URLs need all four tags: `utm_source`, `utm_medium`, `utm_campaign`, and **`utm_id` set to the stable ad-platform campaign ID**. Your site's first-touch cookie must keep `utm_id`, and the redirect that hands the visitor to the app store link must write it to Singular's `pcid`. `pcn` still carries the source or channel label. Ads linking directly to the app keep using the Singular partner integrations.

If your site routes ad clicks through a redirect prefix (for example `/go`), list it in `analytics.attribution.skipLandingPrefixes` so those redirect paths are not read as content pages.

## Validate before you trust a CPI

Before interpreting a campaign's CPI or clean-user CAC:

1. Click a tagged test link, then follow it through the redirect and the install.
2. Check that the backend row for that account carries the same `campaign_id`.
3. Compare Singular's cost with an ad-platform export for the same dates and campaign ID.

## What the numbers are and are not

- `clean_users` uses whatever quality bar your template applies at query time (the Brewline example uses `status = 'verified'`). It is the **current** state, so old cohorts can change as accounts are reviewed.
- Seven-day ROAS appears only after the whole install window matures and Singular actually reports revenue. Until then the cell reads unknown, never 0.
- ROAS is not contribution margin. Rewards, refunds and operating costs need a separate user-cohort ledger.
- Historical ads from before the Singular link and campaign ID tagging cannot be reconstructed from this report.

Singular documents combined campaign fields in its [Reporting API reference](https://support.singular.net/hc/en-us/articles/360045245692-Reporting-API-Reference) and `pcid` in [tracking link parameters](https://support.singular.net/hc/en-us/articles/360018879491-Tracking-Link-Parameters).

See [conversion-connectors.md](conversion-connectors.md) for how this connector fits with GA4 and App Store Connect.
