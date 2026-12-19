# Toolkit update plan (handoff)

Goal: make this public toolkit able to recreate the founder's whole AEO/SEO setup from the marketing repo's engine
(`crush-rewards/marketing`, `apps/engine`): Neon as the primary store, Firecrawl (Alexandria) as the one outside-data
key, no App Store requirement, local-business and online-store coverage. Written 2026-12-19 when usage ran out;
a next agent should be able to continue from here without the chat.

Branch for both repos: `claude/happy-tesla-0zput3`. Do not open or merge anything else without the founder's yes.
Toolkit uses npm; marketing uses pnpm. Never print or commit keys. Costs money: `aeo-analyze`, `aeo-monitor`,
`keyword-intel`, `reddit`, `competitor-content`, the article pipeline. Say the cost, get a yes.

## Decisions (founder, in this conversation)
1. **Neon is the primary store.** Ledger (actions, change log, tactic track record), pipeline DB and every scan result
   (AI answers, GSC pulls, keyword data, indexation, etc.) live in Neon. No `actions.json` fallback. A command exports
   Neon to local JSON or Markdown for reading: `npm run export -- --site <id> --format json|md`.
2. **Hand-edited inputs stay in the repo as files:** site config, brand kit, knowledge base, question panel
   (`aeo-curated-queries.json`), `ontology/maps/*` (brands, themes, intents, prompts, facts, pages, keywords),
   clusters, queues. Written once at setup, reviewed, committed once.
3. **The weekly loop commits nothing.** It reads and writes Neon. Works from a phone, cloud session or scheduled task.
4. **One outside-data key: `FIRECRAWL_API_KEY`.** Replace direct DataForSEO, Apify, Serper and most of Exa with
   Firecrawl Alexandria. Required keys: Firecrawl, Anthropic, `DATABASE_URL` (Neon). Optional: Google service account
   (Search Console + GA4), Perplexity. DataForSEO is NOT a setup key.
5. **AI Overviews:** try Cloro's Google search through Firecrawl first (`provider: cloro`, `capability: search/google`,
   `options.include.aioverview: true`, +2 Cloro credits). Make one test call (a few credits) to see whether cited source
   links come back real or as Google `goto` redirects (`googleGoto` is not accepted by that capability). If sources
   are usable, drop DataForSEO entirely. If not, keep an optional, unlisted `DATAFORSEO_LOGIN`/`PASSWORD` fallback for
   that one call only (the engine's `getAiOverview` + `google-goto.ts` resolve redirects). Monid has AI Overview
   endpoints (serpapi, litescrape, anyapi) but needs a wallet and the founder's OK per paid run; last resort.
6. **`npm run setup` asks for the domain only.** Claude reads the brand name and one-line description off the site and
   shows them back for the person to confirm in the facts review. Articles default to Markdown; Sanity is a setting
   to switch on later.
7. **App Store / Singular must never be required.** Websites with no app work end to end. Every step that touches
   `app-store`, `singular`, `singular-paid`, `attribution` skips cleanly with no key (the suites already SKIP without
   `SINGULAR_API_KEY`; verify `app-store`, ontology ingest and `doctor` do too, and that nothing in `setup` asks).
8. **Address the gaps for local businesses and online stores** (public toolkit only; see section F).
9. **Engine side too:** the marketing engine moves scan results into Neon as well (done, section A).

## Ontology (for docs)
Three layers. (1) Schema: fixed (`ontology/schema.json`: 11 object types, 12 link types, 12 opportunity types), same for
every business; rules in `decisions/rules/` are written against it. (2) Maps: per business, written by Claude at setup
and reviewed by the person: brands (own + competitors + `notConfusedWith`), themes, intents (with `value`
high/medium/low), prompts (the question panel), facts (each with a source URL), pages, keywords. (3) The graph:
generated every run from maps + data, never hand edited (`sites/<id>/ontology/derived/`). Business type changes the
maps and which optional sources are on, not the schema. The engine also has `keywords.json` + review files that the
toolkit lacks: port them.

## Target user flow
1. Person makes their own copy via "Use this template" (private) and opens it in Claude Code (local or cloud).
2. Claude reads `AGENTS.md` -> `add-site` skill; `npm install`; `npm run doctor` says which keys are missing and what each
   switches off.
3. Person creates accounts and sets keys (`.env` locally, environment secrets in cloud; never in chat): Firecrawl,
   Anthropic, Neon `DATABASE_URL` (Claude can create the Neon DB with the Neon CLI after browser login).
4. `npm run setup`: asks the domain; runs `db-init` (idempotent); scaffolds `sites/<id>/`; Claude researches the business
   per `setup/AGENT-SETUP.md` (brand kit, facts with source URLs, competitors, name collisions, 60-130 question panel,
   clusters, starter queue). Validator must pass.
5. Person reviews facts and the question panel (a scanned question is never reworded: reword = new id).
6. First scan, after Claude states the cost and gets a yes: collect answers via Firecrawl, analyze, rebuild ontology,
   write ranked actions to Neon.
7. "What should I fix first?" -> `npm run ledger -- list`; "I did X" -> `ledger mark`; weekly loop rescans, checks due
   actions, learns, adds actions.
8. Articles: `write-article` skill; person rewrites the body; pipeline adds links/FAQ/metadata, publishes to Markdown or Sanity.

## Done so far
**A. Marketing repo (`crush-rewards/marketing`, branch above, commit 6953fc5): engine run data in Neon.**
`apps/engine/shared/site-data.ts` (table `engine_site_files`: one row per file; gzip for text; per-file rev; manifest
`sites/<site>/.data-sync.json`, git-ignored; no merge, conflicts named and left, `--force` picks a side),
`shared/with-site-data.ts` (wrapper: pull before, push after; `SITE_DATA=off` disables; honors `--env <file>`),
`shared/site-data-cli.ts` (`npm run data -- status|pull|push|export`), tests
(`shared/lib/__tests__/site-data.test.ts`), package.json scripts wrapped (`intelligence`, intel suites, `health`,
`keyword-intel`, `ranks`, `aeo-collect/analyze/live-check/brand-index/tiers`, `ledger`, `keywords-fit`, ...), CLAUDE.md
and the two agent specs updated. Verified against a real local Postgres (push, fresh-clone pull, conflicts both ways,
force, gzip). Engine: 107 files / 945 tests pass; typecheck errors (27) are all pre-existing in `packages/schema`.
Run data = `aeo-runs/`, `aeo-proof/`, `aeo-scans/`, `*-snapshots/` (dated files; `latest.json` stays local).
**Still to do on that PR:** (a) the one-time import needs the founder's `DATABASE_URL`: run
`npm run data -- push --all` in `apps/engine`, then `npm run data -- status` should show everything same; (b) only
after that, with the founder's yes, stop tracking those folders in git (they cost real money; do not delete before
the import is verified); (c) scheduled-task id `trig_015wqp8BP9RjbseCYdzUrLcM` named in `.claude/working-rules.md` was
"not found" when queried: tell the founder, do not recreate; (d) the weekly run's "PR per run" step in
`agents/seo-aeo-watch.md` can now drop run-data files from its PR.

**B. Toolkit (this repo): started porting engine improvements since 12-08** (WIP committed with this file).
Baseline before changes: 97 test files / 852 tests pass, `tsc` clean. Applied cleanly from the engine diff
(`git -C <marketing> diff e68a612 81ec96b -- apps/engine/<path>`, path-mapped: engine `shared/ontology/*` -> toolkit
`ontology/*`, engine `tools/ledger/*` -> toolkit `decisions/ledger/*`): `shared/db.ts`, `lib/anthropic.ts`,
`lib/apify.ts` (Bearer token), `lib/dataforseo.ts` (goto-link resolution), `lib/google-auth.ts`
(`GOOGLE_CREDENTIALS_JSON`; Drive auth removed on purpose), `ontology/load-seeds.ts`, `intelligence/aeo/shared.ts`,
`intelligence/claude-search.ts`, `intelligence/commands/aeo-monitor.ts`, `decisions/ledger/{execution,priority,priority-eval}.mjs`,
test `dataforseo-aio.test.ts` (fixtures renamed to a fictional brand). Copied new files: `shared/lib/google-goto.ts`,
`shared/lib/claude-client.ts`, tests `claude-client`, `google-auth`, `apify-auth`. **Not yet wired or verified: run
`npm run typecheck && npm test` first** (claude-client is not yet imported by `anthropic.ts`/`aeo-monitor`; check the
patches' imports).

## Remaining work (do in this order)
**B2. Finish porting (task 3).** Patches that did NOT apply cleanly and need a manual merge (regenerate with the
command above): `shared/config.ts` (ENGINE_ANTHROPIC_API_KEY, GOOGLE_CREDENTIALS_JSON), `shared/doctor.ts` (engine split
it into `doctor-probes.ts`: copy that file and its tests, strip Crush/Synthia/Vercel/Hostinger/ops probes),
`ontology/build.ts`, `ontology/canonical.ts` (new tactics: directory-listing, etc.), new `ontology/ledger-check.ts`
(copy from engine `shared/ontology/ledger-check.ts`; `ontology/build.ts` already references it),
`intelligence/commands/app-store.ts` + `intelligence.ts` + `suites.ts` (keep App Store optional), `tools/aeo-proof/lib.mjs`
and `analyze.mjs` (also bring `tiers.mjs`, `compare.mjs`, `bakeoff.mjs` if generic, `lib.test.mjs`),
`decisions/ledger/ledger.mjs` (~225 lines: `log` command for manual work, weekly `sync-ontology --run`, `prioritize`,
`history`, `export`, `build-canonical.mjs`, `manual.test.mjs`), `execution.test.mjs`. Also port `keywords.json` map +
review files and `shared/ops-hygiene` only if generic (probably skip). Do NOT port: Drive drafts (`draft-store.ts`),
cover/inline-image stages and Vertex Imagen, `product-publish`/`legal-publish`, `new-users`, paid one-offs, JEV
experiments, Hostinger mail, Spreadjam export, clay-studio, Crush/Synthia site data. Strip every Crush/Synthia/founder
name from comments and fixtures; `sites/example-site` stays the fictional example.

**B3. Neon as the store (task 2).** Copy engine `tools/ledger/{store.mjs,schema.sql}` to `decisions/ledger/`
(`@neondatabase/serverless` dependency; `ENGINE` path in `store.mjs` must point at the toolkit root for `.env`).
Rewrite toolkit `ledger.mjs` file I/O (`actions.json`, `learnings.json/.md`, lines ~25-90) to use the store; keep
`db-init`, `export`, `db-import` (for people with old files), `history`. Port `shared/db-sync.ts` + `db-sync-cli.ts` and
`engine_site_db`. Port `shared/site-data.ts`, `with-site-data.ts`, `site-data-cli.ts` from the marketing commit above
(they read `sites/*/site.config.ts` for ids; toolkit has `shared/sites/`); wrap the toolkit's npm scripts the same way
(`ledger`, `intelligence`, `aeo-analyze`, `aeo-monitor`, `health`, `keyword-intel`, `ranks`, `intel:*`, ...). Add
`npm run export -- --site <id> --format json|md` (reuse `site-data-cli.ts export`). Make `from-scan.mjs`/`run.mjs`
read/write through Neon. `.gitignore`: `sites/*/.data-sync.json`, scan folders no longer committed. Tests: pure
planners and a fixture test like the engine's; verify against a local Postgres (`apt-get install postgresql`, a
node-postgres pool passed as `query`).

**C. Outside data through Firecrawl (task 4).** Add a small `shared/lib/alexandria.ts` client (REST
`https://api.firecrawl.dev/v2/scrape` with `{ alexandria: [{provider, capability, options}] }`, as `tools/aeo-proof/lib.mjs`
`firecrawl()` already does; results in `data.alexandria[i].data|records`; up to 20 calls per request; Bearer
`FIRECRAWL_API_KEY`). Map: keywords volume/ideas/suggestions/difficulty -> `dataforseo/keywords/*`; ranked keywords,
domain overview, competitors -> `dataforseo/domains/*`; backlinks -> `dataforseo/backlinks/*`; organic SERP ->
`dataforseo/serp/google-organic` or `cloro/search/google`; AI answers -> `cloro/answers/*` (already used);
Reddit/TikTok/Instagram/Facebook -> `scrapecreators/*` (e.g. `reddit/post-comments` already used); competitor ads ->
`adyntel` (`meta-ads/library/advertiser`, `google/ads`, `linkedin/*`) and `adstransparency-google-com`; semantic search
-> Firecrawl search; Serper (blog research, serp-check) -> Firecrawl search / cloro google. Read each contract first
(`alexandria_library_search` `cat /library/<category>/<provider>/<capability>.md`; recorded examples under
`/examples/<provider>/<capability>.json`) and keep the toolkit's existing result types by mapping responses. Each
capability bills credits: print the price (`firecrawl_find_tools` with `includeCosts`) in dry runs. Doctor: Firecrawl key
required; DataForSEO/Apify/Serper/Exa removed from `.env.example` (keep a commented optional DataForSEO line only if the
AIO test fails). Perplexity stays optional (direct API, not on Cloro). Also compare Alexandria vs direct DataForSEO
prices once.

**D. Setup and App Store (task 5).** `setup/setup.ts`: ask only the domain; fetch the site (Firecrawl), infer brand name
and description, pass to `scaffold.ts`/agent brief; default `output.kind` markdown; add `db-init` step and a
`DATABASE_URL` check (offer Neon CLI). Update `setup/AGENT-SETUP.md` (brand/description inference, point 4 above).
Audit: with no `ASC_*`/`SINGULAR_*` keys, `npm run doctor`, `intelligence`, the suites and `ontology/ingest/app-store.ts`
+ `singular.ts` must run with no errors or noise. Conversion falls back to GA4 key events.

**E. Docs and skills.** README (quick start = the flow above, Neon + Firecrawl, `export`), AGENTS.md job table (add
`export`, `data`), `.claude/skills/{add-site,weekly-loop,write-article}` (weekly loop: no git commits; `npm run ledger`
via Neon), `docs/how-it-works.md`, `.env.example`, `docs/sources/*`. Add a "business types" page (website, app,
local, store) listing which optional sources apply.

**F. Local business and online store sources (task 6).** New ingests in `ontology/ingest/`, a snapshot command each,
and a rule each in `decisions/rules/` with a fixture test in `decisions/__tests__/`; extend `ontology/schema.json`
only with new opportunity types if needed (keep the schema otherwise identical to the engine's). Local: Google
Business Profile and map pack. Look in Alexandria first (`grep -ril "google maps\|business profile\|local pack\|places"
/library`; `places` category, `cloro/search/google` local results, `searchapi`, `crux`), plus reviews, NAP consistency,
"near me" panel questions and a local panel template in `AGENT-SETUP.md`. Store: product/shopping results
(`cloro/search/google-product`, `chatgpt-shopping`), marketplace/price visibility, product feed and schema.org
Product/Offer checks, shopping-intent panel template. Both: opt-in via site config (`siteType: website|app|local|store`),
no keys beyond Firecrawl.

**G. Verify and ship (task 7).** `npm run typecheck && npm test` green in both repos (toolkit baseline 852 tests; engine
945). End-to-end on `sites/example-site` with a throwaway Neon branch and the Firecrawl key (ask for the key via
`request_credential`; ask before paid calls). Then: mark PRs ready only on the founder's word; never merge.

## Facts that save time
- Marketing engine files to read: `tools/ledger/{store.mjs,schema.sql,ledger.mjs}`, `shared/db-sync.ts`,
  `shared/site-data.ts`, `shared/lib/{google-goto,claude-client,dataforseo,apify}.ts`, `tools/aeo-proof/{lib,collect}.mjs`
  (`cloro()` batches up to 10 calls), `apps/engine/CLAUDE.md` (Database section).
- Founder rules that apply to the public toolkit: no secrets in code or chat; never invent facts about a business (each
  fact needs a source URL); ledger actions stay individual (never bundle, never mark done what the person did not do);
  question ids are stable; keep changes small and match style.
- Engine-only things (Drive drafts, images, Hostinger mail, Spreadjam) are intentionally out of the public repo.
