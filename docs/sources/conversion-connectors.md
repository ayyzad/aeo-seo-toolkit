# Conversion connectors

The decision rules never read a vendor. They read a small set of neutral names, and any source that writes those names can feed them. GA4 is the default and needs nothing extra. Singular and App Store Connect are optional and add what a GA4 key event cannot see: installs and registrations by channel, and where in the store an install came from.

Examples use the fictional brand Brewline (home espresso machines plus a companion app, `brewline.example`).

## The contract

Rules in `decisions/rules/seo.ts` read these names from observations in the graph.

| Name | On | Meaning |
|---|---|---|
| `metrics.conversions` | page, channel | Conversions in the window. For a page, the GA4 key event or a vendor's store taps. For a channel, installs. (`storeTaps`, `installs` are accepted as older spellings.) |
| `metrics.allChannelSessions` | page | Sessions landing on the page from every channel, not just organic search. The denominator for a page's conversion rate. |
| `metrics.newUsers` | channel | New users the channel brought in. The denominator for a channel's rate. |
| `metrics.registrations` | channel | Accounts created. `null` means unknown (the cohort is not mature yet), never 0. |
| `props.conversionsReliable` | page | `true` only when the conversion count can be trusted for this window. Unreliable counts are ignored. (`tapsReliable` is accepted as the older spelling.) |
| `props.botLike` | channel | Many sessions, none engaged. Never judged and kept out of the site rate. |
| `props.class`, `props.channel` | channel | The channel class (search, social, referral, app-store ...) and its label. |

Rates on small segments carry a Wilson interval (`shared/seo/proportion.ts`, minimum sample 30). A rule only fires when the intervals clear each other, so a 5-session page is never a finding.

## GA4 is the default

`npm run health` joins Search Console to GA4 per landing page and writes two things the rules need:

- `conversions`: the count of the GA4 key event named by `site.analytics.primaryKeyEvent` (`EXAMPLE_GA4_PRIMARY_KEY_EVENT` in the example site), pulled with GA4's per-event `keyEvents:<name>` metric.
- `allChannelSessions`: sessions for that landing page across all channels.

The join is written as a separate `ga4-conversions` observation per page, so organic `sessions` are not disturbed. It is marked reliable only when the event is configured as a key event in GA4, has sessions in the window, has at least one conversion, and was not created after the window started. If GA4 refuses the event, the pull returns an unreliable result instead of failing health, and the report says why. The page rule then falls back to GA4 key events per organic session.

With GA4 alone you get the page-level decisions below. You do not get channel-level ones.

## Which decisions they feed

- `conversion-gap` (page): enough sessions, and the page's conversion rate upper bound sits under half the site's. The fix is the call to action, not the ranking.
- Page value bump: a page whose conversion rate lower bound clears the site rate gets +0.1 on every decision about it.
- `conversion-gap` and `channel-yield` (channel): need channel observations from an attribution connector (today only the Singular ingest, source `singular`). A channel whose rate clears the site's is a `channel-yield` (grow it). One installing under half the site's rate is a `conversion-gap`.

## Optional: Singular

Website to install attribution. `npm run singular` writes a funnel report and a dated snapshot under `sites/<site>/singular-snapshots/`. The ontology ingest (`ontology/ingest/singular.ts`) turns it into the neutral names: `conversions` and `allChannelSessions` per landing page, and `newUsers`, `installs`, `registrations` per channel. `npm run singular-paid` adds campaign spend to installs and seven-day revenue (see [paid-attribution.md](paid-attribution.md)), and `npm run attribution` compares the sources.

- **Key**: `SINGULAR_API_KEY`. Unset means the steps are skipped and `npm run doctor` shows singular as skipped.
- **Cost**: the Singular Reporting API on your account plan, no per-call fee. Reports are asynchronous, so a run takes a few minutes.
- **Site config**: `analytics.attribution` in the site config holds what is specific to your app, so none of it lives in code: `singularAppName`, the cohort `events` and `retainedUsersId` (cohort metric ids are opaque, copy them from Singular), `conversionsReliableFrom` (the date the key event started firing correctly), the tracking-gap dates (`websiteLinkLiveFrom`, `serverAttributionFrom`, `sdkLiveFrom`, `eventsTrackedFrom`) and `skipLandingPrefixes` for redirect paths such as `/go`. With no cohort events configured the run still works and reports registrations as unknown.
- **Rules it holds**: group GA4 by first-user source, not session source; a Singular `null` is unknown until the cohort period is mature; backend events count once per user and app events count per occurrence, never on one axis. An "Organic" install is not a new user, because reinstalls and updates by existing users land there. Count new users with registrations.

## Optional: App Store Connect

Splits the installs another source calls "Organic" by where in the store they came from: search, browse, a web referrer, an app referrer. Also impressions, product page views, named referrers and territory. It has no search terms; Apple does not expose them. `npm run app-store` is read-only and writes `sites/<site>/app-store-snapshots/`; the ingest (`ontology/ingest/app-store.ts`) writes one `app-store` channel per store source with `firstTimeDownloads`, `redownloads`, `impressions` and `productPageViews`. These are context for the graph and the brief; no decision rule reads them yet, because they are store-side counts, not website conversions.

- **Keys**: `ASC_ISSUER_ID`, `ASC_KEY_ID` (the id in the `.p8` file name; any other id is a 401), `ASC_PRIVATE_KEY_PATH` (keep the file outside the repo), and an app id from `analytics.appStore.appId` (`EXAMPLE_ASC_APP_ID` in the example site) or `ASC_APP_ID`. Any one missing means skipped.
- **Cost**: free, read-only.
- **One manual step**: the Analytics Report requests are created in App Store Connect (an ongoing request, plus a one-time snapshot if you want history). Apple stops an ongoing request nobody reads, so leave the step in the free suite.
- A day with no rows yet reads as unknown, never 0, and marks the run degraded. Only complete runs replace `latest.json`.

## Writing a connector for another vendor

This is how you replace Singular (AppsFlyer, Adjust, Branch), add Android through Google Play Console, or bring in TikTok, Facebook, Instagram or Google Ads with your own developer accounts. Follow the four parts below.

Four parts, in this order.

1. **Pull.** A command in `intelligence/commands/<vendor>.ts` that calls the vendor's API. Read the key from `.env`, and take ids, app names and dates from the site config, never from code. Do nothing when the key is unset.
2. **Dated snapshot.** Write `sites/<site>/<vendor>-snapshots/<window>.json` and promote `latest.json` only on a complete run. Carry a `health` field (`ok`, `degraded`, `failed`) and `generatedAt`. Keep unknown as `null`, never 0.
3. **Ingest.** Add `ontology/ingest/<vendor>.ts`, called from `ontology/build.ts` and listed in `ontology/load-seeds.ts`. It reads the snapshot structurally (only the fields it uses) and writes Page and Channel observations. Skip a `failed` run.
4. **Neutral metrics.** Write the names in the contract above and nothing vendor-specific that a rule would have to know. Set `props.conversionsReliable` honestly: false while a tag was broken or a cohort is immature. Set `props.class` and `props.channel` on channels, and `props.botLike` where the data shows it.

Then register it:

- add the command to `package.json` scripts and a step in `intelligence/suites.ts` with `requiresEnv` listing its keys, so it is skipped when they are unset, and an honest `why` and cost;
- add its keys to `ENV_REQUIREMENTS` in `shared/config.ts` and a commented block in `.env.example`;
- add a doctor probe in `shared/doctor.ts` that reports skipped when the key is unset;
- add a test that feeds a snapshot through the ingest and asserts the neutral names (see `ontology/__tests__/singular-ingest.test.ts`).
