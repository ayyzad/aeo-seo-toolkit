# The database (Neon)

Everything the toolkit learns lives in one Postgres database on [Neon](https://neon.tech): the action ledger,
every change to it, the tactic track record, and every scan result (AI answers, Search Console pulls, keyword
data, indexation, reports). Hand-edited inputs (site config, brand kit, question panel, `ontology/maps/*`,
clusters, queues) stay in the repo as files.

So the weekly loop commits nothing. It works the same from a laptop, a cloud session, a phone or a scheduled
task, and two machines never fight over a file in git.

## Set it up once

1. Create a free Neon project (the console, or `npx neonctl projects create` after `npx neonctl auth`).
2. Copy its connection string into `.env` as `DATABASE_URL=postgres://…` (in a cloud session, set it as an
   environment secret instead; never paste it into a chat).
3. Apply the schema (safe to run again): `npm run ledger -- db-init`.
4. Check: `npm run doctor` shows `database reachable, ledger schema applied`.

On a network with an allowlist (a cloud sandbox, a company proxy): the toolkit talks to Neon over HTTPS, and the
host it calls is the region's API host, not the one in the connection string. For
`ep-xxx.c-17.us-east-1.aws.neon.tech` that is `api.c-17.us-east-1.aws.neon.tech`. If Node ignores your proxy, run
with `NODE_USE_ENV_PROXY=1` (Node 22.21 or later).

## What lives where

| Table | Holds | Written by |
|---|---|---|
| `ledger_actions` | one row per action (the whole action as `doc`, plus status, kind, tactic for SQL) | `npm run ledger -- …` |
| `ledger_changes` | every insert, update and delete with the action before and after | the same, automatically |
| `ledger_learnings` | the tactic track record and its notes | `npm run ledger -- learn` |
| `site_files` | run data: `aeo-runs/`, `aeo-scans/`, `aeo-reports/`, `research/`, every `*-snapshots/` folder | the npm scripts (see below) |
| `site_db` | the article pipeline's SQLite database, one copy per site | `npm run db-sync -- push` |

## How run data moves

The files under `sites/<id>/` are this machine's working copy. The npm scripts that read or write run data
(`aeo-analyze`, `aeo-monitor`, `health`, `keyword-intel`, `intelligence`, `ledger`, the `intel:*` suites, …) run
through `shared/with-site-data.ts`: it pulls the site's files from Neon before the command and pushes what the
command wrote after. A fresh clone starts with the whole history; nothing a paid pull bought stays on one machine.

- `npm run data -- status [--site <id>]`: what differs between here and Neon.
- `npm run data -- pull|push [--site <id> | --all] [--force]`: move files by hand.
- Nothing merges. A pull never replaces a file changed here; a push never replaces a row another machine
  changed. Both name the file and leave it; `--force` picks a side.
- `SITE_DATA=off npm run …` runs on local files only. Calling a script with `npx tsx` directly skips the sync.
- `latest.json` pointers sync too: they are the seeds `npm run intelligence` reads.

## Read it as files

`npm run export -- --site <id> [--format json|md] [--out <dir>]` writes the ledger, its track record and every
run-data file (unpacked) into a local folder, by default `output/data-export/<id>-<date>/`. `--format md` gives the
ledger and track record as Markdown pages.

Other views:

- `npm run ledger -- history --site <id> --id <action id>`: every change to one action, when and by whom.
- `npm run ledger -- export --site <id> [--out <file>]`: the ledger as one JSON file.

## Coming from the file-based ledger

Older copies kept the ledger in `sites/<id>/actions.json` and `learnings.json`. Load them once into an empty
database with `npm run ledger -- db-import --site <id>`; it reads every action back and compares before it reports.
Then `npm run data -- push --all` copies the run-data folders up. Only after `npm run data -- status` shows every
file the same, stop tracking those folders in git.

## The article pipeline's database

The pipeline keeps runs, drafts and caches in `data/<id>.db` (SQLite) on whichever machine ran it. To finish a run
on another machine: `npm run db-sync -- push --site <id>` where it ran, then `npm run db-sync -- pull --site <id>`
on the other. A pull keeps the replaced file as a backup; neither side's work is overwritten without `--force`.

## Tests

`TEST_DATABASE_URL=postgres://… npm test` also runs `decisions/ledger/store.pg.test.mjs` against that database
(it creates and drops the toolkit's tables there, so use a throwaway database or Neon branch).
