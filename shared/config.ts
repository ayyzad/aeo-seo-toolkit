import { readFileSync, existsSync } from 'fs';
import { resolve } from 'path';

let _envLoaded = false;

/**
 * Load env files from process.cwd(). Later files do not override keys already
 * present in process.env (so shell exports win). Within files, `.env` loads
 * first and `.env.local` can fill gaps but will not clobber `.env`.
 */
function loadEnv() {
  if (_envLoaded) return;
  _envLoaded = true;

  for (const name of ['.env', '.env.local']) {
    const envPath = resolve(process.cwd(), name);
    if (!existsSync(envPath)) continue;
    const content = readFileSync(envPath, 'utf-8');
    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx === -1) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      const val = parseEnvValue(trimmed.slice(eqIdx + 1));
      if (!process.env[key]) {
        process.env[key] = val;
      }
    }
  }
  // Cloud sessions reserve ANTHROPIC_API_KEY for the session itself, so the toolkit's key is stored there as
  // ENGINE_ANTHROPIC_API_KEY. When it is set it is the toolkit's key, whatever ANTHROPIC_API_KEY holds.
  if (process.env.ENGINE_ANTHROPIC_API_KEY) process.env.ANTHROPIC_API_KEY = process.env.ENGINE_ANTHROPIC_API_KEY;
}

/**
 * Parse a raw .env value. Honors surrounding single/double quotes (returning
 * their contents verbatim); for unquoted values, strips an inline `#` comment
 * that starts the value or is preceded by whitespace.
 */
function parseEnvValue(raw: string): string {
  const v = raw.trim();
  if (v[0] === '"' || v[0] === "'") {
    const end = v.indexOf(v[0], 1);
    if (end !== -1) return v.slice(1, end);
  }
  const comment = v.match(/(?:^|\s)#/);
  return (comment ? v.slice(0, comment.index) : v).trim();
}

export function required(key: string): string {
  loadEnv();
  const val = process.env[key];
  if (!val) throw new Error(`Missing required env var: ${key}. Copy .env.example to .env and fill in your keys.`);
  return val;
}

export function optional(key: string, fallback: string): string {
  loadEnv();
  return process.env[key] || fallback;
}

/** Shared (non-Sanity) service configs. Sanity creds live in each site config. */
export const config = {
  get anthropic() {
    return { apiKey: required('ANTHROPIC_API_KEY') };
  },
  get serper() {
    return { apiKey: required('SERPER_API_KEY') };
  },
  get firecrawl() {
    return { apiKey: required('FIRECRAWL_API_KEY') };
  },
  get exa() {
    return { apiKey: optional('EXA_API_KEY', '') || undefined };
  },
  get dataforseo() {
    return {
      login: optional('DATAFORSEO_LOGIN', '') || undefined,
      password: optional('DATAFORSEO_PASSWORD', '') || undefined,
    };
  },
  get openai() {
    return { apiKey: optional('OPENAI_API_KEY', '') || undefined };
  },
  get googleAI() {
    return {
      apiKey: required('GOOGLE_CLOUD_API_KEY'),
    };
  },
};

export function getConfig() {
  return config;
}

/**
 * Connection descriptors for `npm run doctor`.
 *
 * Per-site settings (GSC property, GA4 property, Sanity dataset) are not listed here: they live
 * in `sites/<id>/site.config.ts`, which reads whatever env names you choose with `optional()`.
 * The example site uses an `EXAMPLE_` prefix (`EXAMPLE_GSC_SITE_URL`, ...); give each of your
 * sites its own prefix so two sites never share a property by accident. `npm run setup`
 * writes the getters for you. Nothing reads an unprefixed `GSC_SITE_URL` or `GA4_PROPERTY_ID`.
 */
export type EnvRequirement = {
  key: string;
  domain: 'shared' | 'blog' | 'intelligence';
  required: boolean;
  description: string;
};

export const ENV_REQUIREMENTS: EnvRequirement[] = [
  { key: 'ANTHROPIC_API_KEY', domain: 'shared', required: true, description: 'Claude (pipeline, AEO gaps, hydrate, optimizers); in a cloud session store it as ENGINE_ANTHROPIC_API_KEY' },
  { key: 'CLAUDE_VIA_AI_GATEWAY', domain: 'shared', required: false, description: 'Set to 1 to send every Claude call through Vercel AI Gateway instead of the Anthropic key' },
  { key: 'AI_GATEWAY_API_KEY', domain: 'shared', required: false, description: 'AI Gateway key (or VERCEL_AI_GATEWAY_KEY); in a cloud environment hold it as a network secret instead' },
  { key: 'DATABASE_URL', domain: 'shared', required: true, description: 'Postgres (Neon) connection string: the action ledger, its history and every scan result live there' },
  { key: 'SERPER_API_KEY', domain: 'blog', required: true, description: 'Google SERP (research + hydrate coverage)' },
  { key: 'FIRECRAWL_API_KEY', domain: 'blog', required: true, description: 'Web scraping (research, verify, AEO sources)' },
  { key: 'GOOGLE_CLOUD_API_KEY', domain: 'shared', required: false, description: 'Gemini through its developer API (only for aeo-monitor; the Firecrawl collection does not need it)' },
  { key: 'SANITY_PROJECT_ID', domain: 'blog', required: false, description: 'Sanity project ID (only when a site uses output.kind = "sanity")' },
  { key: 'SANITY_DATASET', domain: 'blog', required: false, description: 'Sanity dataset (default: production)' },
  { key: 'SANITY_API_TOKEN', domain: 'blog', required: false, description: 'Sanity write token (only when a site uses output.kind = "sanity")' },
  { key: 'OPENAI_API_KEY', domain: 'intelligence', required: false, description: 'ChatGPT through its developer API (only for aeo-monitor)' },
  { key: 'PERPLEXITY_API_KEY', domain: 'intelligence', required: false, description: 'Adds Perplexity to the answer collection (aeo-analyze / aeo-collect); not on Cloro' },
  { key: 'GSC_CREDENTIALS_PATH', domain: 'intelligence', required: false, description: 'Path to GSC service-account JSON (also used for GA4 if GA4_CREDENTIALS_PATH unset)' },
  { key: 'GOOGLE_CREDENTIALS_JSON', domain: 'intelligence', required: false, description: 'The service-account JSON itself (raw or base64), for cloud sessions with no key file; used when no credentials path is set' },
  { key: 'GA4_CREDENTIALS_PATH', domain: 'intelligence', required: false, description: 'Optional override SA JSON for GA4 (defaults to GSC_CREDENTIALS_PATH)' },
  { key: 'APIFY_TOKEN', domain: 'intelligence', required: false, description: 'Apify API token (transport for the Reddit scraper, the competitor ads libraries and competitor social posts)' },
  { key: 'EXA_API_KEY', domain: 'blog', required: false, description: 'Semantic search / claim verification' },
  { key: 'SINGULAR_API_KEY', domain: 'intelligence', required: false, description: 'Optional conversion connector: Singular Reporting API (npm run singular, singular-paid). Unset = skipped, GA4 conversions are used' },
  { key: 'ASC_ISSUER_ID', domain: 'intelligence', required: false, description: 'Optional conversion connector: App Store Connect issuer id (npm run app-store)' },
  { key: 'ASC_KEY_ID', domain: 'intelligence', required: false, description: 'Optional: App Store Connect API key id (the id in the .p8 file name)' },
  { key: 'ASC_PRIVATE_KEY_PATH', domain: 'intelligence', required: false, description: 'Optional: path to the App Store Connect .p8 private key (keep it outside the repo)' },
  { key: 'ASC_APP_ID', domain: 'intelligence', required: false, description: 'Optional: numeric App Store app id (or EXAMPLE_ASC_APP_ID in a site config)' },
  { key: 'DATAFORSEO_LOGIN', domain: 'intelligence', required: false, description: 'DataForSEO API login email (keyword/competitor Labs)' },
  { key: 'DATAFORSEO_PASSWORD', domain: 'intelligence', required: false, description: 'DataForSEO API password (dashboard → API access)' },
  { key: 'INTEL_REPORTS_DIR', domain: 'intelligence', required: false, description: 'Absolute folder where intel-suite copies its reports and intel-brief reads them' },
  { key: 'INTEL_BRIEF_MODEL', domain: 'intelligence', required: false, description: 'Claude model for the intel brief (default: the Opus model in the code)' },
  { key: 'INTEL_CACHE_DIR', domain: 'intelligence', required: false, description: 'Folder for the provider response cache (default: ./data)' },
  { key: 'AEO_CHATGPT_MODEL', domain: 'intelligence', required: false, description: 'Pin the ChatGPT model the AEO scan asks (default: chat-latest)' },
  { key: 'AEO_GEMINI_MODEL', domain: 'intelligence', required: false, description: 'Pin the Gemini model the AEO scan asks (default: gemini-flash-latest)' },
  { key: 'AEO_CLAUDE_MODEL', domain: 'intelligence', required: false, description: 'Pin the Claude model the AEO scan asks (default set in intelligence/claude-search.ts)' },
];
