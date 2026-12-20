# AEO + SEO toolkit: guide for coding agents

This repo links every data source into one ontology graph; rules read the graph and produce ranked
actions; a ledger tracks what was done and whether it worked. Read `README.md` for the picture and
`docs/how-it-works.md` for the mechanics.

## Where things live
- `sites/<id>/`: one folder per site (config, brand kit, ontology maps, question panel, queues, ledger).
  `sites/example-site/` is a complete fictional example: copy its shapes, never its facts.
- `ontology/`: the graph, its data-source ingests, canonical names. `decisions/`: the rules that turn the graph into
  decisions (`rules/`) and the ledger that tracks actions (`ledger/`). `intelligence/`: commands that pull data.
  `blog/`: article pipeline. `shared/`: clients, `content/` store (Markdown or Sanity), config. `setup/`: `npm run setup`.
- `sites/<id>/ontology/derived/` and `latest.json` files are generated: never edit them by hand.
- Run data (scans, snapshots, the ledger) lives in Postgres (`DATABASE_URL`, see `docs/neon.md`), not in git. Commit only
  the hand-edited inputs. The weekly loop commits nothing.

## Jobs, and the command for each
| The person says | You run |
|---|---|
| "add a site for example.com" / "set this up" | follow `SETUP.md` (the `add-site` skill): you run every command, the person only logs in and pastes keys |
| "run the weekly loop" / "what changed?" | the `weekly-loop` skill |
| "what should I fix first?" | `npm run ledger -- list --site <id>` (ranked); explain the top few with their evidence and what drove each: AEO (AI answers), SEO (search and site data) or AEO + SEO |
| "I did X" | `npm run ledger -- mark --site <id> --id <action id> --status done --what "<what changed>"` |
| "did it work?" | `npm run ledger -- check --site <id>`, then `npm run ledger -- learn --site <id>` |
| "write an article on X" | the `write-article` skill |
| "check my setup / keys" | `npm run doctor` |
| "I did X" (no action for it yet) | `npm run ledger -- log --site <id> --tactic <tactic> --target <url> --title "<what>" --what "<what changed>"` |
| "show me everything" / "export it" | `npm run export -- --site <id> --format md` (or `json`) |
| "is the data in sync?" | `npm run data -- status --site <id>` (`pull` / `push`); the article pipeline's own copy: `npm run db-sync` |
| "check our local listing / product pages" | `npm run local-presence` / `npm run store-presence -- --site <id>` (`--dry-run` for the credits) |

## Rules
- **Costs money.** Outside data goes through Firecrawl and costs credits: `aeo-analyze` (5 credits an answer), `ranks`,
  `keyword-intel`, `prospect`, `reddit`, `social`, `ads-intel`, `competitor-content`, `serp-check`, the map and shopping
  results of `local-presence` / `store-presence`, and the article pipeline. Run the `--dry-run` first (it prints the
  credits), say the total and get a yes. The ontology, ledger, export and data commands are free.
- **Never invent facts about a business.** Every fact in `ontology/maps/facts.json` needs a source URL you read. Wrong-claim detection depends on it.
- **Ledger actions stay individual.** Never bundle several actions into one, and never mark one done that the person did not do.
- **Question ids are stable.** Rewording a panel question means a new id, or trends stop comparing like with like.
- **Secrets stay in `.env`** (gitignored). Never print or commit a key.
- Node 22, npm, TypeScript (ESM). `npm test`, `npm run typecheck`. Match the surrounding style; keep changes small.

## Adding a rule or a data source
Rule: a function in `decisions/rules/` that reads the graph/seed and returns `Decision[]`, plus a fixture test in
`decisions/__tests__/`. Source: a command that writes a dated snapshot, an ingest in `ontology/ingest/` that adds objects
and links, and (if it should drive actions) a rule that reads them. See `docs/how-it-works.md`.
