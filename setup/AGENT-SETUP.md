# Agent setup brief

You are a coding agent (Claude Code, Codex or similar) running headless in this repo. A person ran
`npm run setup` and gave only the domain; a site folder now exists at `sites/<id>/`. Setup read the brand
name (`displayName`) and a one-line description (`about`) off the home page and wrote them into
`sites/<id>/site.config.ts`. Those two values are a guess until you check them. Your job is to
research the business and write the data files the toolkit needs. A validator
(`npm run validate-site -- --site <id>`) checks your work; run it and fix every error before you stop.

**Read first:** every file under `sites/example-site/`. It is a complete, working example for a
fictional brand and is the reference for each file's shape. Match its structure exactly.

## Rules

- Write only inside `sites/<id>/`. Never edit code, `.env`, or another site.
- Do not run paid commands (`aeo-analyze`, `aeo-monitor`, `keyword-intel`, `reddit`, `competitor-content`). The setup script runs the first scan after you finish, once the person agrees to its cost.
- Never invent facts about the business. Every entry in `facts.json` needs a `source` URL you actually read. If you could not verify something, leave it out and say so in your final summary.
- Do not ask questions: you are headless. Make a sensible choice and note it in the summary.
- Write natural language, the way people talk. No keyword stuffing, no marketing superlatives.

## Procedure

### 1. Learn the business
Read the site's own words: home page, product or service pages, pricing, about, FAQ, and the sitemap
(`https://<domain>/sitemap.xml`) to find the rest. Use your web fetch tool; if `FIRECRAWL_API_KEY` is set, Firecrawl gives cleaner pages. Note: what is sold, to whom, price range, differentiators, what is *not* offered, and any numbers the site states.

### 2. Check the name and description in `site.config.ts`
Compare `displayName` and `about` with what the site says about itself. Fix them in place when they are wrong:
`displayName` is the name customers use (not a tagline or a legal entity name); `about` is one plain sentence on
what the business sells and to whom (replace any `TODO:` text). Add any other spelling of the name to
`analytics.brandTerms` (lowercase). Report both final values first in your summary: the person confirms them.

Then set `siteType` (see `docs/business-types.md`): `local` for a business people visit or call, with a `local`
block (address, city and phone copied exactly from the site's contact page, plus 3-6 `mapsQueries`); `store` for an
online shop, with a `store` block (`productPages` if the product URLs do not contain `/products/`, plus 3-6
`shoppingQueries`); otherwise leave it out. Never guess an address or phone: if the site does not show them, leave
`siteType` out and say so in your summary.

### 3. `brand-kit.json` and `knowledge-base.json`
Start from the copies already in the site folder (they are the example's) and **replace every value**.
- `brand-kit.json`: `foundations` (brandName, domain, about, voice), `contentTypes.general` and `formattingRules`, `writingRules` (seo, tone, compliance), `audiences.primary`. Voice and tone come from how the site actually writes.
- `knowledge-base.json`: `product` (name, tagline, description, 4-8 keyFeatures, differentiators), `contact`, `industryContext`, `competitors` (5-10: name + the angle they take), `searchQueries` (6-12 queries the business wants to rank for).

### 4. Competitors and name collisions
Search "<brand> alternatives", "<brand> vs", and the category's "best X" lists. Keep real, currently operating competitors that appear in those results; confirm each one's domain. Then search the brand name on its own: if other companies, products or people share the name, record them as `notConfusedWith` on the own brand (name, `terms` that signal the other meaning, their `domains`). This stops the toolkit counting an AI answer about the wrong entity as a mention.

### 5. `ontology/maps/brands.json`
Exactly one `role: "own"` brand, then 5-10 `role: "competitor"` brands. Each: `slug`, `name`, `aliases` (lowercase spellings people use, including misspellings and the domain), `domains`.

### 6. `ontology/maps/themes.json` and `intents.json`
- `themes`: 4-8 topic buckets with `code` (kebab-case), `label`, and `patterns` (lowercase phrases that signal the theme in a question).
- `intents`: 15-35 groups of "what the asker wants" with `id` (kebab-case), `label`, and `value` = how much a visit from that intent is worth to the business: `high` (ready to buy or compare), `medium`, or `low` (learning, no buying signal yet).

### 7. The question panel (the most important step)
Write 60-130 questions a real person would type into ChatGPT, Gemini or Claude about this market. Cover:
- ~15% **branded** ("What is <brand>?", "Is <brand> worth it?", a fact about the brand);
- ~50% **unbranded** buying and category questions ("best X for Y", "which X has Z", price-range questions);
- ~20% **competitor** questions ("<brand> vs <competitor>", "alternatives to <competitor>");
- ~15% **how-to and learn** questions the business could answer with an article.
Vary phrasing and specificity; use the vocabulary buyers use, not the company's jargon. For a `local` or `store`
site, shift the mix as `docs/business-types.md` describes (area names, opening hours, prices, delivery and returns). Never reword a question once written (a rewording is a new id).

Write it twice, consistently:
- `aeo-curated-queries.json`: the panel the monitor scans. Pick the 30-60 most valuable questions. Fields per prompt: `id` (kebab-case, stable), `question`, `clusterId` (a cluster from step 8), `brandAxis` (`branded` | `unbranded` | `competitor-seeded`), `intent` (`informational` | `commercial` | `transactional` | `navigational`), `journey` (`learn` | `compare` | `choose`), `claim` (a short kebab-case label for what a good answer must establish, e.g. `product-identity`, `competitive-compare`, `feature-match`, `how-to`), `words` (`category` = the market's own product words, `buyer` = the problem in the buyer's words with product words left out; tag the unbranded prompts, roughly half each), `intelSources: ["cluster-core"]`. The file is `{ "version": 2, "panelId": "<site>-core-<yyyy-mm>", "frozenAt": "<today>", "notes": "...", "prompts": [...] }`.
- `ontology/maps/prompts.json`: every question including the curated ones. Fields: `id` (e.g. `<2-3 letter site code>-p-<7 hex of sha1(text)>`), `text`, `aliases: []`, `sources: {"curated": "<curated id>"}` where one exists, `intent` (an id from `intents.json`), `themes` (codes from `themes.json`), `tier` (`core` for every prompt that is also in `aeo-curated-queries.json`, `full` for the rest: core is scanned often, full every couple of weeks), `premiseConflict: false` (true only if the wording presupposes something the business cannot honestly claim, such as "no fees"), `addedAt` (today, YYYY-MM-DD).

### 8. `clusters.json` and the starter queues
3-6 topic clusters: `id` (kebab-case), `title`, `shortTitle`, `targetKeyword`, `description`, `hubSlug: null`, `spokes: []`, `status: "planning"`, `category` (one of the site's content type names: `guides`, `comparisons`).
Then put 5-10 starter articles in `queues/<content type>/queue.json`, chosen from questions the site does not already answer well. Entry fields: `contentType`, `clusterRole` (`hub` | `spoke`), `clusterId`, `keywords`, `questions`, `topics` (the working title), `audience`, `fit`, `tier` (`P1`-`P3`), `angle` (what would make this article better than what ranks now).

### 9. `ontology/maps/facts.json` and `pages.json`
- `facts`: 5-15 verified statements about the business: `id` (`F1`, `F2`, ...), `text`, `section`, `source` (URL you read). Prefer facts an AI engine could get wrong: prices, limits, availability, warranty, who it is for.
  A fact is read as complete: every answer that adds to it is marked wrong. So never write a list (opening
  hours, prices, plans, countries) that leaves an item out. Give the whole list, or leave the fact out. When
  two pages disagree, read both again (an appointment time is not an opening time), and cite the page the fact
  is taken from.
- `misconceptions`: leave `[]`. They are added later, from what AI engines actually say in the first scan.
- `pages.json`: the canonical URL of each key page and any URL that redirects to it.

### 10. Validate and report
Run `npm run validate-site -- --site <id>`. Fix every error; read each warning and fix it if it is cheap. Finish with a short summary: what you wrote, anything you could not verify, any competitor or name collision you were unsure about, and what the person should check by hand first.

## What happens next (for context)
The setup script then runs the first scan after the person agrees to its cost: `aeo-analyze` (collects each AI assistant's answer to the panel through Firecrawl, records mentions, citations and wrong claims), `intelligence` (builds the ontology graph from every data source and runs the decision rules), and `ledger sync-ontology` (turns decisions into tracked actions with result checks, in the database). Good panels and accurate facts are what make those decisions useful.
