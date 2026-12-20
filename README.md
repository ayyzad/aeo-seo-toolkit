# AEO + SEO Toolkit

**Connect your data sources. The ontology works out what to do next.**

Most SEO and AEO tools show you a dashboard per source: one for Google Search Console, one for keywords,
one for what ChatGPT says about you. You read them all and decide what matters.

This toolkit links them. Every source feeds one **ontology** (a graph of your pages, questions, brands,
competitors and claims). Rules read the graph and produce a ranked list of **actions**, each with its
evidence. You get "fix this claim on this page" instead of six reports.

```
┌────────────────────┐ ┌────────────────────┐ ┌────────────────────┐ ┌────────────────────┐
│   SEARCH & SITE    │ │     AI ANSWERS     │ │       MARKET       │ │       YOURS        │
│   Search Console   │ │  ChatGPT, Gemini   │ │   Reddit, rivals   │ │attribution, stores │
│   GA4, keywords    │ │Copilot, Perplexity │ │    ads, social     │ │   your own facts   │
└──────────┬─────────┘ └──────────┬─────────┘ └──────────┬─────────┘ └──────────┬─────────┘
           │                      │                      │                      │
           └──────────────────────┴──────────┬───────────┴──────────────────────┘
                                             ▼
             ┌──────────────────────────────────────────────────────────────┐
             │                           ONTOLOGY                           │
             │   one graph: pages, questions, brands, competitors, claims   │
             └───────────────────────────────┬──────────────────────────────┘
                                             ▼
             ┌──────────────────────────────────────────────────────────────┐
             │                          DECISIONS                           │
             │     rules read the graph and score every possible action     │
             └───────────────────────────────┬──────────────────────────────┘
                                             ▼
             ┌──────────────────────────────────────────────────────────────┐
             │                            LEDGER                            │
             │   each action tracked with a baseline and a re-check date    │
             └───────────────────────────────┬──────────────────────────────┘
                                             ▼
             ┌──────────────────────────────────────────────────────────────┐
             │                           RESULTS                            │
             │  did it work? The answer feeds the next round of decisions   │
             └──────────────────────────────────────────────────────────────┘
```

## What you get

- **A ranked action list** such as "AI engines say your warranty is one year (it is two): add a fact box to `/machines`", with the evidence and the questions it should fix.
- **A tracked ledger.** Every action you take is recorded with a baseline and a date to re-check, so the toolkit learns which tactics work for your site and stops suggesting the ones that don't.
- **An AEO monitor.** It asks ChatGPT, Gemini, Claude and Google AI Overviews your questions on a schedule and records who is mentioned, who is recommended, what is cited, and what is wrong.
- **An article pipeline** (optional). Research, brief, draft, links, FAQ, publish. It writes Markdown files, or a Sanity dataset if you use one.

See [what the output looks like](docs/examples/).

## Quick start

Open [Claude Code](https://claude.com/claude-code), [Codex](https://github.com/openai/codex) or any coding agent and paste:

```
Set up the AEO + SEO toolkit for example.com. Follow https://github.com/ayyzad/aeo-seo-toolkit/blob/main/SETUP.md
```

The agent does the rest: it downloads the toolkit, creates a free database for you, researches your site, and
writes your question panel, competitors and facts. You do three things: log in to the accounts it links you to
(Neon for the free database, Anthropic for the reasoning, Firecrawl for the AI answers), paste the two keys into a
file it opens for you, and confirm how it describes your business. Then it runs the first scan (about 27 Firecrawl
credits per question, roughly 1,500 for a usual panel, only after you say yes) and shows you the first actions,
best first.

Prefer the terminal? `git clone`, `npm install`, `npm run setup` does the same with prompts.

**What lives where.** The files you edit (site config, brand kit, question panel, ontology maps, clusters,
queues) stay in the repo and are committed once, at setup. Everything a run produces (AI answers, Search
Console pulls, keyword data, the ledger) lives in the database, so the weekly loop commits nothing and runs
the same from a laptop, a cloud session or a scheduled task. `npm run export -- --site <id> --format md`
writes it all out to read.

## The data sources

Firecrawl covers every outside source; Google and the conversion connectors are optional and switch on when
you add them. `npm run doctor` shows which are connected. Prices are Firecrawl credits, and every paid command
prints its total in a dry run first.

| | Source | Key | What it adds | Cost |
|---|---|---|---|---|
| **Search & site** | Google Search Console | service account ([guide](docs/gsc-setup.md)) | Clicks, impressions, indexation, decay, cannibalization | Free |
| | Google Analytics 4 | same service account | Engagement, AI referral traffic, conversions | Free |
| | Keywords, rankings, backlinks | `FIRECRAWL_API_KEY` (DataForSEO tools) | Search volume, difficulty, rival rankings, backlinks | Paid |
| | Google results and AI Overviews | `FIRECRAWL_API_KEY` (Cloro) | Who ranks, what Google's AI box says and which pages it cites | Paid |
| | Web search | `FIRECRAWL_API_KEY` | Research and claim checks for the article pipeline | Paid |
| **AI answers** | Cloro, through Firecrawl's Alexandria library | `FIRECRAWL_API_KEY` (plus optional `PERPLEXITY_API_KEY`) | What ChatGPT, Gemini, Google AI Mode, Copilot, Google AI Overviews and Perplexity actually answer, and who they name, recommend and cite; wrong claims about you | Paid |
| | Pages the engines cite | `FIRECRAWL_API_KEY` | Reads each cited page (listicle, review, forum thread, rival site) to learn why it was cited and whether you fit | Paid |
| **Market** | Reddit | `FIRECRAWL_API_KEY` (ScrapeCreators) | What your market asks and complains about | Paid |
| | Competitor pages | `FIRECRAWL_API_KEY` | What rivals publish and how they frame it | Paid |
| | Competitor ads and social | `FIRECRAWL_API_KEY` (Adyntel, ScrapeCreators) | Which themes rivals pay to push, which angles earn engagement, which are open ([guide](docs/sources/ads-and-social.md)) | Paid |
| **Yours** | Attribution and paid campaigns | `SINGULAR_API_KEY` | Which channels bring people who convert, and spend against conversions ([guide](docs/sources/conversion-connectors.md)) | Your account |
| | App Store Connect | `ASC_*` | Store downloads and page views (apps only; never required) | Your account |
| **Local and stores** | Your own pages, map results, shopping results | `FIRECRAWL_API_KEY` for maps and shopping | Name, address and phone everywhere; Product data; where you show in maps and shopping ([business types](docs/business-types.md)) | Free checks, paid results |
| | Your facts | `sites/<id>/ontology/maps/facts.json` | What is true about you, so wrong claims can be detected | Free |

The answers come from the consumer apps, collected through Firecrawl (5 credits per answer), so one Firecrawl key covers
all of them except Perplexity, which has its own. Anthropic does the reasoning (setup research, briefs, claim checks, reading
the answers). Firecrawl also reads the cited pages and fetches pages for claim verification.
No Firecrawl? `npm run aeo-monitor` asks OpenAI, Gemini and Claude through their developer APIs instead
(`OPENAI_API_KEY`, `GOOGLE_CLOUD_API_KEY`, `ANTHROPIC_API_KEY`); those are API answers, not the consumer apps' own. The suite runner labels every step free, paid-API or LLM, and
`npm run intel-suite -- --suite free --dry-run` shows what would run before anything is spent.

**Make it yours.** Every source is a small connector that writes observations into the ontology, so none is
required and any can be swapped. Replace Singular with AppsFlyer, Adjust, Branch or your own warehouse, add Google Play
Console next to App Store Connect for Android, or connect TikTok, Facebook, Instagram and Google Ads with your own
developer accounts. The recipe is four steps, in
[docs/sources/conversion-connectors.md](docs/sources/conversion-connectors.md).

## Everyday commands

```bash
npm run aeo-analyze -- --site my-site      # ask the AI assistants your questions (via Firecrawl), then read the answers: what is wrong, who wins, which pages get cited
npm run aeo-monitor -- --site my-site      # optional, no Firecrawl: ask OpenAI, Gemini and Claude directly through their APIs
npm run health -- --site my-site           # Search Console trends
npm run intelligence -- --site my-site     # rebuild the ontology and the decisions from every source
npm run ledger -- sync-ontology --site my-site   # turn the decisions into tracked actions
npm run ledger -- list --site my-site      # your actions, best first
npm run ledger -- mark --site my-site --id a-1234 --status done --what "Added the fact box"
npm run ledger -- check --site my-site     # score the actions that are due for a result check
npm run ledger -- log --site my-site --tactic fact-box --target https://my-site.com/machines --title "Warranty fact box" --what "Added it"   # record work you did on your own
npm run local-presence -- --site my-site   # local businesses: name, address and phone on your pages (+ map results)
npm run store-presence -- --site my-site   # online stores: Product data on product pages (+ shopping results)
npm run export -- --site my-site --format md     # everything in the database, written out to read
npm run data -- status --site my-site      # run data in the database vs this checkout
```

Everything lives in `package.json` scripts; `npm run doctor` shows which keys are set and what is switched off.

## Where articles go

Each site picks one in `sites/<id>/site.config.ts`:

```ts
output: { kind: 'markdown', dir: 'content' }                       // files in sites/<id>/content (default)
output: { kind: 'sanity', projectId, dataset, apiToken }           // a Sanity dataset
```

Everything that reads or writes posts goes through one interface (`shared/content/`), so the optimizers
and link tools work the same on both. The Sanity schema is in `packages/sanity-schema`.

## How the pieces are laid out

```
setup/             npm run setup: interview, agent handoff, validator
sites/<id>/        one folder per site: config, brand kit, ontology maps, question panel, queues, ledger
ontology/          the graph and its data sources (GSC, GA4, AEO, keywords, Reddit, competitors)
decisions/         the rules that turn the graph into actions, plus the ledger that tracks them
intelligence/      the commands that pull data and run the pipeline
blog/              the article pipeline
shared/            clients, content store, config
```

**To add a rule:** write a function in `decisions/rules/` that reads the graph and returns decisions,
and add a test. **To add a data source:** write an ingest in `ontology/ingest/`. Neither needs changes elsewhere.

## Using it with an agent

`CLAUDE.md` and `AGENTS.md` tell Claude Code or Codex how this repo works, so you can ask in plain words
("add a site for example.com", "what should I fix first?", "I added the fact box, record it").

## License

MIT
