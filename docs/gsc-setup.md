# Google Search Console and GA4 access

The SEO commands (`health`, `ranks`, `indexation`, `decay`, `cannibalization`, `rising-queries`, `page-meta`)
read Search Console. Engagement and AI-referral reports read GA4. Both use one Google **service account**.
Everything else (AEO scans, ontology, ledger) works without them; those commands just report "not configured".

## 1. Create the service account
1. In [Google Cloud Console](https://console.cloud.google.com/), create or pick a project.
2. Enable **Google Search Console API** and **Google Analytics Data API** (APIs & Services → Library).
3. IAM & Admin → Service Accounts → Create. No roles needed.
4. Open the account → Keys → Add key → JSON. Save the file somewhere outside the repo (for example `~/.config/aeo/gsc.json`).
5. Put its path in `.env`: `GSC_CREDENTIALS_PATH=/Users/you/.config/aeo/gsc.json`.

## 2. Give it access
- **Search Console:** open your property → Settings → Users and permissions → Add user → the service account's email (it ends in `iam.gserviceaccount.com`) → permission **Restricted** is enough for reading.
- **GA4:** Admin → Property access management → add the same email with the **Viewer** role. Put the numeric property id (Admin → Property settings; not the `G-XXXX` id) in `.env`.
  If you want a separate service account for GA4, set `GA4_CREDENTIALS_PATH`.

## 3. Tell the site which property to read
`sites/<id>/site.config.ts` reads `<SITE>_GSC_SITE_URL` (for example `sc-domain:example.com` for a domain property, or `https://example.com/` for a URL-prefix property) and `<SITE>_GA4_PROPERTY_ID`, where `<SITE>` is the site id upper-cased with dashes as underscores. `npm run setup` fills sensible defaults.

## 4. Check
`npm run doctor` probes each credential and reports what works. Search Console data lags two to three days; a brand-new property has little history, so first reports are thin.
