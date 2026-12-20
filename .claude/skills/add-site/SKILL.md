---
name: add-site
description: Set up a new site in the AEO + SEO toolkit (scaffold, research, ontology maps, question panel, first scan). Use when the person wants to add or onboard a site or domain.
---

Working directory: the repo root.

1. Check `.env` (`npm run doctor`). `ANTHROPIC_API_KEY`, `FIRECRAWL_API_KEY` and `DATABASE_URL` are required; the rest
   (Google, Singular, App Store) are optional and only switch sources on. Ask for a missing required key; never print one.
2. Run `npm run setup`. It creates the database tables (`ledger db-init`), asks for the domain only, reads the brand name
   and a one-line description off the site, scaffolds `sites/<id>/` (Markdown output by default), then hands the research
   to a coding agent using `setup/AGENT-SETUP.md`.
3. If you are that agent: follow `setup/AGENT-SETUP.md` exactly, write only inside `sites/<id>/`, then run
   `npm run validate-site -- --site <id>` and fix every error.
4. Show the person the brand name, description, `siteType` and facts you wrote, with their sources, and ask them to
   confirm. Then commit `sites/<id>/` once: these are the hand-edited inputs. Run data goes to the database, not git.
5. Do not run the paid first scan yourself; `npm run setup` asks the person first.
