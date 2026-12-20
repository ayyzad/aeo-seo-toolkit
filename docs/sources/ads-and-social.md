# Competitor ads and competitor social posts

Two optional sources. Both read public pages through Firecrawl's library (Adyntel for ads, ScrapeCreators for social
posts), and both answer the same question:
**which themes do your rivals push, and which ones are nobody's?** Leave them out and everything else still works.

| | Competitor ads | Competitor social |
|---|---|---|
| Command | `npm run ads-intel -- --site <id>` | `npm run social -- --site <id>` |
| Reads | Meta Ad Library, Google Ads Transparency | Instagram, TikTok, Facebook posts (captions; no TikTok subtitles) |
| Key | `FIRECRAWL_API_KEY` | `FIRECRAWL_API_KEY` |
| Config | `sites/<id>/ads-intel.json` | `sites/<id>/social-accounts.json` |
| Writes | `sites/<id>/ads-intel-snapshots/<date>.json` and `latest.json` | `sites/<id>/social-snapshots/<date>.json` and `latest.json` |
| Suite | `intel:market` and `intel:full` | `intel:market` and `intel:full` |

## Cost

Firecrawl credits: 5 per advertiser for Meta ads and 10 for Google ads (5 plus 5 for the ad text), and 1 per page of
posts per social account. The command prints the total before it runs. Responses are cached for
seven days in `data/intel-cache.db`, so a re-run is free; `--force` bypasses the cache and spends again.
`--dry-run` prints what would run and calls nothing, with or without a key.

Keep the lists short. Three or four rivals with `maxAdsPerAdvertiser: 20` and `resultsLimit: 20` is enough for the
rules; more accounts add cost faster than they add signal.

## Config

`sites/example-site/ads-intel.json` lists advertisers. Ads are looked up by the advertiser's first entry in `domains`
(or `facebookUrl` for Meta when there is no domain); `metaSearch` and `googleSearch` are no longer used.
`domains` and `urlHints` (for example an app-store package id) are how the scraper drops keyword noise, such as a tea
shop that matches "Cuppa". Set `role: "own"` for your own brand, and `enabled: false` to keep a row without scraping it.

`sites/example-site/social-accounts.json` lists accounts: `id`, `role` (`competitor` or `own`), `platform`, `username`,
`brand`. The rules read competitors only, so there is no need to scrape your own accounts to feed them.

## Themes come from your site, not the code

Both sources match post and ad text against `sites/<id>/ontology/maps/themes.json`, the same file Reddit and
competitor pages use. Nothing about espresso, or any category, is built into the scrapers. Change a theme's patterns and
the next `npm run intelligence` re-reads the copy already in the snapshots; no new scrape is needed.

## What each source writes into the graph

- Every ad becomes a `ContentAsset` with `assetKind: "ad"`, linked `ownedBy` its advertiser's brand, `expressesTheme`
  each theme its copy matches, and `landsOn` any of your pages it links to.
- Every post becomes a `ContentAsset` with `assetKind: "organic_post"` and its engagement metrics
  (likes + comments + shares), linked to the account's brand and to its themes. Caption and spoken transcript both count.

## Decisions they feed

The rules in `decisions/rules/seo.ts` count competitor assets per theme and per kind (ads, social, Reddit, competitor
pages). Your own ads and posts are never counted.

- **Counter paid messaging** (`competitive-messaging`): two or more competitor ads express a theme, so organic content
  should counter-position instead of echoing it.
- **Creative angle** (`competitive-messaging`): at least two competitor posts on a theme, the best with 100 or more
  engagement. The evidence lists the posts to learn from.
- **White-space angle**: the community discusses a theme, competitor pages barely touch it, and no competitor ad leads
  with it. Ads supply the "no competitor ad leads with it" part.
- **Community pain**: people keep raising a theme on Reddit; "0 of N competitor ads express it" is added as evidence.
- **Cross-channel narrative**: a theme shows up in two or more of community, competitor content and ads.

## Check it works

```bash
npm run social -- --site example-site --dry-run
npm run ads-intel -- --site example-site --dry-run
npx vitest run ontology/__tests__/ads-social-ingest.test.ts
```

Only a full, error-free run replaces `latest.json`, the file the ontology reads. A run filtered with `--account`,
`--platform`, `--advertiser`, `--own-only` or `--competitors-only`, or one where any account or advertiser failed, still
writes the dated file but leaves `latest.json` alone.

## Adding a source of your own

The same four pieces, each in its own place:

1. **Snapshot.** A command in `intelligence/commands/` pulls data, normalizes it to a typed record, and writes
   `sites/<id>/<name>-snapshots/<date>.json` plus `latest.json` (copy `shared/social/snapshot.ts`; it is about 50 lines).
   Keep the scraping in `shared/<name>/` so the command stays thin.
2. **Seed.** Add the name and path to `SeedName` and `SEED_PATHS` in `ontology/load-seeds.ts`.
3. **Ingest.** `ontology/ingest/<name>.ts` turns each record into a `ContentAsset` (set a distinct `assetKind`), links it
   to a brand with `resolveBrand` and to themes with `matchThemes`, and call it from `ontology/build.ts`.
   `ontology/ingest/social.ts` is the shortest complete example.
4. **Rule.** Add the source to `MetricSource` in `ontology/types.ts`, count its assets per theme next to
   `themeAssetCounts` in `decisions/rules/seo.ts`, and emit a `Decision` whose `evidence` names the source.
   Then add a step to `intelligence/suites.ts` with an honest `why` (what it calls, what key it needs, what it costs).
   Test the whole path like `ontology/__tests__/ads-social-ingest.test.ts`: snapshot in, decision out.
