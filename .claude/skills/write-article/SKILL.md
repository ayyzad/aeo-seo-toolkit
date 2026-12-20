---
name: write-article
description: Produce an article for a site through the pipeline (research, brief, draft, human rewrite, links, FAQ, publish). Use when the person wants a blog post or guide written or published.
---

Working directory: the repo root. The pipeline calls paid APIs: say the cost and get a yes first.

0. The pipeline keeps its state in `sites/<id>/data/*.db`, mirrored in the database. On a machine that did not run the
   last pipeline step, `npm run db-sync -- pull --site <id>` first, and `npm run db-sync -- push --site <id>` after.
1. Pick the next queued topic: `npm run next -- --site <id>` (or `npm run queue -- --site <id>` to see the queue).
2. `npm run produce -- --site <id>` runs research, brief and draft, then writes the draft to `sites/<id>/drafts/` and pauses.
3. Tell the person where the draft is. They rewrite the body in their own words and set `status: ready` in its frontmatter.
4. `npm run finish -- --site <id>` adds internal links and the FAQ and publishes through the site's output: a Markdown file under `sites/<id>/content/`, or a Sanity draft.
5. Record it: `npm run ledger -- mark --site <id> --id <action id> --status done --what "Published <slug>"` if the article came from an action.
