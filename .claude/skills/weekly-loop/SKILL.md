---
name: weekly-loop
description: Run the AEO + SEO refresh loop for a site (scan, analyse, rebuild the ontology, update the action ledger) and summarise what changed. Use for "run the weekly loop", "refresh", "what changed since last time".
---

Working directory: the repo root. Ask which site if there is more than one (`ls sites`).

The loop reads and writes the database (`DATABASE_URL`): every command pulls the site's run data first and pushes
what it wrote afterwards. It commits nothing and needs no git, so it runs the same from a laptop, a cloud session or
a scheduled task. Never commit or push anything as part of it.

1. **Say the cost first.** Steps 2 and 3 spend Firecrawl credits. Run each paid command with `--dry-run` first (it prints
   the credits), tell the person the total, and get a yes.
2. `npm run aeo-analyze -- --site <id>`: ask the AI assistants the question panel through Firecrawl (5 credits an answer), then read the answers (wrong claims, who wins, cited pages). With no Firecrawl key, run `npm run aeo-monitor -- --site <id>` first and it reads that scan.
3. Pull the other sources: `health` and `indexation` (free, need the Google service account), `ranks`, `keyword-intel`,
   `reddit`, `competitor-content` (Firecrawl credits), and for a local or store site `local-presence` / `store-presence`
   (own pages free, map and shopping results paid; see `docs/business-types.md`). `npm run doctor` shows what is set.
4. `npm run intelligence -- --site <id>`: rebuild the ontology and the decisions (free).
5. `npm run ledger -- sync-ontology --site <id>` then `npm run ledger -- check --site <id>` (scores actions whose check date has passed) and `npm run ledger -- list --site <id>`.
6. Summarise in plain words: what moved since last run (visibility, wrong claims), which earlier actions worked, and the top five open actions with their evidence. Do not mark anything done.
