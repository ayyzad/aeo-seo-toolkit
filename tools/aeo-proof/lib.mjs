// Shared pieces for the AEO proof: keys, Claude, Firecrawl, URL handling. Node 22. Keys come
// from the repo's .env (pass --env to use another file) and the environment.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";

export const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : fallback;
};
export const flag = (name) => process.argv.includes(`--${name}`);

export const ENGINE = join(dirname(fileURLToPath(import.meta.url)), "../..");
/**
 * The keys: .env, with shell exports winning (a cloud session has no .env, only its environment). An
 * explicit --env that does not exist is an error, not a silent run with no keys. Cloud sessions reserve
 * ANTHROPIC_API_KEY for the session itself, so there the toolkit's own key is ENGINE_ANTHROPIC_API_KEY;
 * an ANTHROPIC_API_KEY written in .env still wins, since only the person puts one there.
 */
export function loadKeys({ envPath, explicit = false, env = process.env } = {}) {
  if (explicit && !existsSync(envPath)) throw new Error(`--env file not found: ${envPath}`);
  const fileEnv = Object.fromEntries(
    (existsSync(envPath) ? readFileSync(envPath, "utf8") : "")
      .split("\n")
      .filter((l) => /^[A-Z0-9_]+=/.test(l))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).replace(/^["']|["']$/g, "")]),
  );
  const keys = { ...fileEnv, ...Object.fromEntries(Object.entries(env).filter(([k, v]) => /^[A-Z0-9_]+$/.test(k) && v)) };
  const anthropicKey = fileEnv.ANTHROPIC_API_KEY || env.ENGINE_ANTHROPIC_API_KEY;
  if (anthropicKey) keys.ANTHROPIC_API_KEY = anthropicKey;
  return keys;
}

export const ENV = loadKeys({ envPath: arg("env", join(ENGINE, ".env")), explicit: arg("env") !== undefined });

export const MODELS = { fast: "claude-haiku-5-5", judge: "claude-sonnet-5-5", writer: "claude-opus-5-5" };
// Made on first use, so importing this file (tests, dry runs) needs no key.
let client;
const claude = () => (client ??= new Anthropic({ apiKey: ENV.ANTHROPIC_API_KEY }));
export const usage = { calls: 0, input: 0, output: 0, cacheRead: 0, byModel: {} };

/** One Claude call that must return JSON. `cached` is a stable prefix marked for prompt caching. */
export async function askJson({ model, system, cached, user, maxTokens = 4000 }) {
  const sys = cached
    ? [{ type: "text", text: cached, cache_control: { type: "ephemeral" } }, { type: "text", text: system }]
    : system;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await claude().messages.create({ model, max_tokens: maxTokens, system: sys, messages: [{ role: "user", content: user }] });
      const u = res.usage ?? {};
      usage.calls++;
      usage.input += u.input_tokens ?? 0;
      usage.output += u.output_tokens ?? 0;
      usage.cacheRead += u.cache_read_input_tokens ?? 0;
      const m = (usage.byModel[model] ??= { calls: 0, input: 0, output: 0, cacheRead: 0 });
      m.calls++;
      m.input += u.input_tokens ?? 0;
      m.output += u.output_tokens ?? 0;
      m.cacheRead += u.cache_read_input_tokens ?? 0;
      if (res.stop_reason === "max_tokens") throw new Error(`truncated at ${maxTokens}`);
      const text = res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
      const parsed = parseJson(text);
      if (parsed !== undefined) return parsed;
      throw new Error("no JSON in reply");
    } catch (e) {
      const status = e?.status;
      if (attempt === 3 || (status && status < 500 && status !== 429)) throw e;
      await sleep(2000 * (attempt + 1));
    }
  }
}

export function parseJson(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  for (const c of [fenced?.[1], text.slice(text.search(/[[{]/)), text]) {
    if (!c) continue;
    try {
      return JSON.parse(c.trim());
    } catch {}
    // Trim trailing prose after the last closing bracket.
    const end = Math.max(c.lastIndexOf("}"), c.lastIndexOf("]"));
    try {
      return JSON.parse(c.slice(0, end + 1).trim());
    } catch {}
  }
  return undefined;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Run `fn` over `items` with at most `n` in flight; keeps order. */
export async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k], k);
      }
    }),
  );
  return out;
}

// ---- Firecrawl ------------------------------------------------------------------------
export const firecrawlCredits = { used: 0 };

async function firecrawl(body) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch("https://api.firecrawl.dev/v2/scrape", {
      method: "POST",
      headers: { Authorization: `Bearer ${ENV.FIRECRAWL_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.status === 429 || res.status >= 500) {
      await sleep(3000 * (attempt + 1));
      continue;
    }
    const json = await res.json().catch(() => null);
    const used = json?.data?.metadata?.creditsUsed ?? json?.data?.creditsCost ?? json?.creditsUsed;
    if (typeof used === "number") firecrawlCredits.used += used;
    return { ok: res.ok, status: res.status, json };
  }
  return { ok: false, status: 0, json: null };
}

/** Page markdown (1 credit; proxy "stealth" for sites that refuse the basic fetch, more credits). */
export async function scrapeMarkdown(url, { proxy } = {}) {
  const r = await firecrawl({ url, formats: ["markdown"], onlyMainContent: true, maxAge: 86_400_000, ...(proxy ? { proxy } : {}) });
  return r.ok ? { markdown: r.json?.data?.markdown ?? "", title: r.json?.data?.metadata?.title ?? "" } : { error: r.status, markdown: "" };
}

/**
 * One of our own pages as markdown. A few sites serve a markdown copy (`<path>.md`, or the home page with
 * Accept: text/markdown); most (Shopify, WordPress) answer with a 404 or the HTML page, and then the page
 * is read through Firecrawl (1 credit). `native` = the site served markdown itself.
 */
export async function ownPageMarkdown(site, url, { get = fetch, scrape = scrapeMarkdown } = {}) {
  const path = new URL(url).pathname.replace(/\/$/, "");
  const r = await get(path ? `${site}${path}.md` : `${site}/`, { headers: { Accept: "text/markdown" } }).catch(() => null);
  if (r?.ok && !/html/i.test(r.headers?.get?.("content-type") ?? "")) {
    const text = await r.text();
    if (text.trim() && !/^\s*<(!doctype|html)/i.test(text)) return { markdown: text, native: true };
  }
  return { markdown: (await scrape(url)).markdown ?? "", native: false };
}

/** The <loc> URLs of a sitemap. A sitemap index is followed into its child sitemaps (Shopify, Yoast). */
export async function readSitemap(url, { get = (u) => fetch(u).then((r) => (r.ok ? r.text() : ""), () => ""), maxChildren = 20 } = {}) {
  const locs = (xml) => [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, "&"));
  const xml = await get(url);
  if (!/<sitemapindex[\s>]/i.test(xml)) return locs(xml);
  const children = await Promise.all(locs(xml).slice(0, maxChildren).map(async (c) => locs(await get(c))));
  return children.flat();
}

/**
 * A Reddit thread's status and comments, through Firecrawl's library (1–2 credits).
 * Reddit refuses direct requests. Returns { archived, locked, createdAt, comments, text } or { error }.
 */
export async function redditThread(url) {
  const r = await firecrawl({ alexandria: [{ provider: "scrapecreators", capability: "reddit/post-comments", options: { url, trim: true } }] });
  const d = r.json?.data?.alexandria?.[0]?.data;
  if (!d?.post) return { error: r.status || "no post" };
  const texts = [];
  const walk = (cs) => {
    for (const c of cs ?? []) {
      if (c.body) texts.push(c.body);
      walk(c.replies?.items);
    }
  };
  walk(d.comments);
  return {
    archived: !!d.post.archived,
    locked: !!d.post.locked,
    createdAt: d.post.created_utc ? new Date(d.post.created_utc * 1000).toISOString().slice(0, 10) : null,
    comments: d.post.num_comments ?? null,
    title: d.post.title ?? "",
    text: [d.post.title, d.post.selftext, ...texts].filter(Boolean).join("\n"),
  };
}

/**
 * Up to 10 consumer-app answer calls in one request, through Firecrawl's library (Cloro provider,
 * 5 Firecrawl credits per answer). Returns one result per call, in order.
 */
export async function cloro(calls) {
  const r = await firecrawl({ alexandria: calls.map((c) => ({ provider: "cloro", capability: c.capability, options: c.options })) });
  const results = r.json?.data?.alexandria ?? [];
  return calls.map((_, i) => results[i] ?? { error: r.status, body: r.json });
}

// ---- URLs -----------------------------------------------------------------------------
export function normUrl(u) {
  try {
    const x = new URL(u.trim());
    x.hash = "";
    for (const k of [...x.searchParams.keys()]) if (/^(utm_|ref$|via$|srsltid|gclid|fbclid|ct$|pt$|platform$)/i.test(k)) x.searchParams.delete(k);
    const host = x.hostname.replace(/^www\./, "").toLowerCase();
    const path = x.pathname.replace(/\/+$/, "") || "";
    const q = x.searchParams.toString();
    return `https://${host}${path}${q ? `?${q}` : ""}`;
  } catch {
    return u;
  }
}
export const hostOf = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
};

const COMMUNITY_HOSTS = ["reddit.com", "youtube.com", "youtu.be", "quora.com", "tiktok.com", "facebook.com", "instagram.com", "x.com", "twitter.com", "medium.com", "substack.com", "threads.net"];

/**
 * own | own_listing | competitor | community | third_party.
 * ownHosts and competitorHosts come from the site's brands (site-profile.mjs); ownListing is an
 * optional pattern for a third-party page that lists our product (a marketplace page).
 */
export function classify(url, ownHosts = [], competitorHosts = [], ownListing = null) {
  const h = hostOf(url);
  if (ownHosts.some((o) => h === o || h.endsWith(`.${o}`))) return "own";
  if (ownListing?.test(url)) return "own_listing";
  if (competitorHosts.some((c) => h === c || h.endsWith(`.${c}`))) return "competitor";
  if (COMMUNITY_HOSTS.some((c) => h === c || h.endsWith(`.${c}`))) return "community";
  return "third_party";
}
