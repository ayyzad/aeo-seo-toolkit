# How it works

The toolkit does one thing differently from a dashboard: it does not show you each source on its own. Every
source writes into one graph, and rules read the graph together.

```
sources                ontology (graph)             decisions              ledger
────────────           ──────────────────           ─────────────────      ─────────────────────
AI answers      ─┐     Brand ── aboutBrand ─ Page   rules/aeo.ts           suggested → in_progress
Search Console  ─┤     Page ── ranksFor ── Intent   rules/seo.ts      ──►  → done → verified
GA4             ─┼──►  Prompt/Theme/Cluster    ──►  (score, evidence,      result checks on a date
Keywords        ─┤     Observation (a metric)       tactic, target)        learnings: what worked
Reddit/ads/…    ─┤     Opportunity (a decision)
Your facts      ─┘
```

## 1. Sources → ontology

A source is three small pieces:

1. **A command** that pulls data and writes a dated snapshot, such as `sites/<id>/seo-snapshots/2026-01-15.json`
   (plus a `latest.json` pointer). Snapshots are committed: pulls cost money and cannot be re-bought.
2. **An ingest** in `ontology/ingest/` that reads the snapshot and adds typed objects and links to the graph:
   a Page with a clicks observation, a Brand mentioned by a Prompt's answer, a Theme expressed by a Reddit thread.
3. **Maps** you own in `sites/<id>/ontology/maps/`: `brands.json` (you and your competitors, with aliases),
   `themes.json`, `intents.json`, `prompts.json`, `facts.json`, `pages.json`. These are how the graph knows that
   "the Steamwell espresso machine" in an answer and `steamwell.example/machines` in Search Console are the same brand.

Because every source resolves to the same brands, pages, intents and themes, a decision can use evidence from
several at once. For example: a question where an AI engine never names you (AEO), whose intent group is high value
(maps), where a competitor's page ranks and yours does not (Search Console), and where Reddit shows people asking
it unanswered (Reddit).

## 2. Ontology → decisions

`npm run intelligence -- --site <id>` builds the graph and runs the rules in `decisions/rules/`. A rule is a function
that reads the graph (or the AEO seed) and returns decisions. A decision has:

- a **score** (0 to 1), the **reasons** and the **evidence** that produced it, and where each piece came from;
- a **tactic** from one fixed vocabulary (`fact-box`, `list-row-pitch`, `comparison-page`, `title-and-description`,
  `indexing`, ...), which also fixes the **kind** of work (accuracy, outreach, new page, page edit, technical, meta, content, community);
- a **target** page and the **prompt ids** the work should move.

Thresholds scale with the size of the run, so a 40-prompt scan and a 300-prompt scan compare.
Two decisions about the same subject with the same tactic are merged, so the same work is never filed twice.

Output: `sites/<id>/ontology/derived/` (`graph.json`, `decisions.json`, `decisions.md`). See [`docs/examples/`](examples/).

## 3. Decisions → ledger

`npm run ledger -- sync-ontology --site <id>` turns decisions into actions in the database (`ledger_actions`, see
[neon.md](neon.md)); `npm run export -- --site <id>` writes them out as JSON or Markdown.
For each decision it asks the ledger what it already knows:

- the same work is already an action → update it (never a duplicate);
- the decision is more evidence for an action that exists → fold it in;
- it is new and scores 0.45 or more → add it as `suggested`, at most 8 new actions per tactic per run, best first (`--min-score` changes the bar).

Each action moves through `suggested → in_progress → sent → done → verified` (or `dismissed`, `superseded`).
When you mark one done, the ledger stores a baseline and schedules result checks. `ledger -- check` scores the checks
that are due (did the wrong claim stop appearing? did clicks move?), and `ledger -- learn` records which
tactics worked on this site (in the database; `ledger -- export` prints them). Those measured results change the next score: a tactic that keeps working rises, one
that doesn't falls.

## Adding a rule

1. Write `function myRule(...): Decision[]` in `decisions/rules/` (copy the shape of an existing rule). Use `kindOf(tactic)`
   so the kind comes from the tactic; if you need a new tactic, add it to `TACTICS` in `ontology/canonical.ts`.
2. Call it from `ontology/build.ts` next to the others.
3. Add a fixture test in `decisions/__tests__/` that builds a tiny graph or seed and asserts the decision and its score.

## Adding a data source

1. Write the command in `intelligence/commands/`, snapshot to `sites/<id>/<name>-snapshots/<date>.json`.
2. Write `ontology/ingest/<name>.ts` (copy `reddit.ts`, the smallest) and call it from `ontology/build.ts`.
3. Add the source name to `MetricSource` in `ontology/types.ts`, and a rule if it should drive actions.
4. Add a step to `intelligence/suites.ts` so `npm run intel-suite` runs it.

## Where articles go

Posts are written and read through one interface (`shared/content/`). A site's `output` picks the backend:
Markdown files (`sites/<id>/content/<slug>.md`, drafts as `<slug>.draft.md`) or a Sanity dataset
(`packages/sanity-schema` has the document types). Optimizers (`optimize-meta`, `optimize-content`, `link-audit`, `link-patch`)
work the same on both.
