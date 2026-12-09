---
name: add-site
description: Set up a new site in the AEO + SEO toolkit (scaffold, research, ontology maps, question panel, first scan). Use when the person wants to add or onboard a site or domain.
---

Working directory: the repo root.

1. Check `.env` exists (`npm run doctor`). If keys are missing, say which features that switches off and continue.
2. Run `npm run setup`. It asks for brand, domain, a one-line description and the output (Markdown or Sanity), scaffolds
   `sites/<id>/`, then hands the research to a coding agent using `setup/AGENT-SETUP.md`.
3. If you are that agent: follow `setup/AGENT-SETUP.md` exactly, write only inside `sites/<id>/`, then run
   `npm run validate-site -- --site <id>` and fix every error.
4. Do not run the paid first scan yourself; `npm run setup` asks the person first.
