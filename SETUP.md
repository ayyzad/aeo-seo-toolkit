---
name: aeo-toolkit-setup
description: Set up the AEO + SEO toolkit for a website from nothing, for a person who does not use the command line. The agent runs every command; the person only creates accounts and pastes keys into a file. Ends with the first ranked actions.
---

# Set up the AEO + SEO toolkit (instructions for a coding agent)

The person gave you this file in Claude Code, Codex or another coding agent and wants the toolkit running for
their website. **You run every command. The person never types one.** They do three things only: sign up for
accounts in their browser, paste keys into a file you open for them, and confirm how their business is described.
You do all the research.

## How to talk to the person
- Plain, short sentences. Say what you are doing and why, one step at a time. No jargon.
- When they must do something, give the exact link and the exact clicks, then wait until they say "done".
- **Keys never go in the chat.** Never ask for a key in chat, and never print, echo or open `.env` yourself.
  If they paste a key in chat anyway, tell them to delete that key and create a new one.
- **Ask before anything that costs money**, with the number of credits first. Only the AI-answer scan costs credits here.
- Never invent a fact about their business. Every fact needs a page of their site you read.

## 1. Get the code
1. If the current folder is not this repo (no `package.json` with `"name": "aeo-seo-toolkit"`), run
   `git clone https://github.com/ayyzad/aeo-seo-toolkit.git` in their home or projects folder and work inside it.
2. Check Node with `node -v`. It must be 22 or later. If it is older or missing: use `nvm install 22` when nvm is
   there; otherwise ask them to install the LTS version from https://nodejs.org (download, double-click, next,
   next) and say "done".
3. Run `npm install`.

## 2. Keys (the only part the person does by hand)
Create `.env` from `.env.example` if it does not exist (`cp .env.example .env`). Check which keys are set
without printing them, for example `grep -c '^ANTHROPIC_API_KEY=.' .env`. For each one that is missing:

**The database (`DATABASE_URL`): you create it.** Tell them: "Your results are stored in a free Neon database.
A browser window will open; sign up or log in, then come back."
1. Run `npx neonctl auth` and wait for the login to finish.
2. Run `npx neonctl projects create --name aeo-toolkit --output json`, and read only the project id from it
   (pipe it through `jq '.project.id'`; the full output holds the connection string). If it asks for an org,
   run `npx neonctl orgs list`, ask which to use, and pass `--org-id`.
3. Write the connection string into `.env` without showing it:
   `printf 'DATABASE_URL=%s\n' "$(npx neonctl connection-string --project-id <id>)" >> .env`
   (remove an empty `DATABASE_URL=` line first so there is only one).

**`ANTHROPIC_API_KEY`: they create it.** "This key lets the toolkit use Claude to read AI answers and research
your site. Go to https://console.anthropic.com/settings/keys, sign up or log in, click Create Key, name it
aeo-toolkit, and copy it. You need a little credit on the account (Settings, Billing)."

**`FIRECRAWL_API_KEY`: they create it.** "This key collects what ChatGPT, Gemini, Copilot and Google's AI say
about your site. Go to https://www.firecrawl.dev/app/api-keys, sign up or log in, and copy your API key. The first
full scan uses about 27 credits per question (about 1,500 for a usual panel), so check your plan has that many."

Then open the file for them to paste into: `open -e .env` on a Mac, `notepad .env` on Windows, `xdg-open .env`
on Linux (or tell them the full path to open). Say: "Paste each key after its `=` sign, with no spaces or quotes,
save, close the file and say done." Check again that each key is set (still without printing it).

Then run `npm run ledger -- db-init` (creates the tables) and `npm run doctor`. Tell them in one line each what
is connected. Google Search Console, GA4, Singular, App Store and Sanity are optional: say they can add those
later and move on. If a required check fails, explain the fix in plain words and repeat this step.

## 3. Their site
1. Ask for their website if they have not given it.
2. Run `npm run setup -- --scaffold-only --domain <domain>`. It reads the name and a one-line description off the
   home page and creates `sites/<id>/`. Note the site id it prints.
3. **The one thing they confirm: how their business is described.** Read their home page and about page, then
   show them the name customers use and one plain sentence on what they sell and to whom. Ask: "Is this how you
   would describe your business? Change anything you like." Write their version into `displayName` and `about` in
   `sites/<id>/site.config.ts`. Everything else is research you do.
4. **You are the setup agent now.** Read `setup/AGENT-SETUP.md` and follow it exactly for that site id, keeping the
   name and description they confirmed: research the site, write the files, and run
   `npm run validate-site -- --site <id>` until it reports no errors. Tell them this takes a few minutes and say
   what you are reading as you go.
5. Show a short summary: the site type (website, app, local business or online store) and why, the competitors,
   how many questions are in the panel, and the facts with the page each came from. Say they can correct anything
   now or later; do not make them approve each item. If you left something out because two pages of their site
   disagree, say which pages, so they can fix the site.

## 4. The first results (free)
- Online store: `npm run store-presence -- --site <id> --free`. Local business: `npm run local-presence -- --site <id> --free`.
- Then `npm run intelligence -- --site <id>`.
Tell them what was found in two or three sentences, even if it is small.

## 5. The first AI scan (costs credits: ask first)
1. Run `npm run aeo-analyze -- --site <id> --dry-run`. Say: "This asks 5 AI assistants all <n> of your questions.
   It costs about <credits> Firecrawl credits, plus about one credit for each page they cite (up to about 50), and
   some Claude usage. OK to run it?" Wait for a yes. If they would rather start small, `--limit 8` asks a sample of
   8 questions (about 220 credits); the full scan can run later.
2. Run `npm run aeo-analyze -- --site <id>` (with `--limit 8` if they chose the sample). It takes a few minutes.
3. Run `npm run intelligence -- --site <id>`, then `npm run ledger -- sync-ontology --site <id>`.
4. **Check before you present.** For every claim the analysis marks wrong, open the page of their site it is about
   and confirm the site really says something else. If the AI answer matches their site, the fact in
   `sites/<id>/ontology/maps/facts.json` is incomplete: show them both and ask which is right. Do not pass on an
   action built on a fact that turned out wrong.
5. Show the top five actions from the intelligence output, best first. For each: what to do, where, and the
   evidence (which questions, which AI assistants, what they said).

## 6. Wrap up
Tell them, in a short list, what they can now ask you in plain words:
- "Scan again" (weekly or after a change): `npm run aeo-analyze -- --site <id>` (dry run first: about 27 credits per question).
- "What should I fix first?", "I did X", "Did it work?" (see `AGENTS.md`).
- "Run the weekly check": the `weekly-loop` skill.
- "Connect Google Search Console": `docs/gsc-setup.md`.
- "Write an article about X": the `write-article` skill.

Ask before committing anything. If they want their site files saved in git, commit only `sites/<id>/` and
`sites/index.ts`. Never commit `.env`.
