import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const lib = fileURLToPath(new URL("./lib.mjs", import.meta.url));

// lib.mjs reads its keys at import, so each case runs in a fresh process with its own argv and env.
function keysWith(envFile, env) {
  const script = `const { ENV } = await import(${JSON.stringify(lib)}); console.log(JSON.stringify({ a: ENV.ANTHROPIC_API_KEY ?? null, f: ENV.FIRECRAWL_API_KEY ?? null }));`;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script, "--", "--env", envFile], {
    env: { PATH: process.env.PATH, ...env },
    encoding: "utf8",
  });
  return JSON.parse(out.trim().split("\n").pop());
}

describe("aeo-proof keys", () => {
  it("reads the environment, with ENGINE_ANTHROPIC_API_KEY over the session's reserved name", async () => {
    const { loadKeys } = await import("./lib.mjs");
    const keys = loadKeys({
      envPath: "/nowhere/.env",
      env: { ANTHROPIC_API_KEY: "session", ENGINE_ANTHROPIC_API_KEY: "toolkit", FIRECRAWL_API_KEY: "fc" },
    });
    expect([keys.ANTHROPIC_API_KEY, keys.FIRECRAWL_API_KEY]).toEqual(["toolkit", "fc"]);
  });

  it("refuses an --env file that does not exist", async () => {
    const { loadKeys } = await import("./lib.mjs");
    expect(() => loadKeys({ envPath: "/nowhere/.env", explicit: true, env: {} })).toThrow(/--env file not found/);
    expect(() => keysWith("/nowhere/.env", {})).toThrow();
  });

  it("lets shell exports win over .env, except the Anthropic key written in .env", () => {
    const file = join(mkdtempSync(join(tmpdir(), "aeo-env-")), ".env");
    writeFileSync(file, 'ANTHROPIC_API_KEY="from-file"\nFIRECRAWL_API_KEY=file-fc\n');
    const keys = keysWith(file, { ANTHROPIC_API_KEY: "session", FIRECRAWL_API_KEY: "fc" });
    expect(keys).toEqual({ a: "from-file", f: "fc" });
  });
});

describe("own pages and sitemaps", () => {
  const res = (status, body, type) => ({ ok: status === 200, status, headers: { get: () => type }, text: async () => body });
  const scrape = async (url) => ({ markdown: `scraped ${url}` });

  it("uses the site's markdown copy when it serves one", async () => {
    const { ownPageMarkdown } = await import("./lib.mjs");
    const get = async () => res(200, "# Hours\nOpen daily", "text/markdown; charset=utf-8");
    expect(await ownPageMarkdown("https://brewline.example", "https://brewline.example/pages/hours", { get, scrape })).toEqual({ markdown: "# Hours\nOpen daily", native: true });
  });

  it("reads the page through Firecrawl when the .md copy is missing or is HTML", async () => {
    const { ownPageMarkdown } = await import("./lib.mjs");
    const missing = async () => res(404, "Not Found", "text/plain");
    const html = async () => res(200, "<!doctype html><html>…</html>", "text/html");
    const url = "https://brewline.example/pages/hours";
    expect(await ownPageMarkdown("https://brewline.example", url, { get: missing, scrape })).toEqual({ markdown: `scraped ${url}`, native: false });
    expect((await ownPageMarkdown("https://brewline.example", "https://brewline.example/", { get: html, scrape })).native).toBe(false);
  });

  it("follows a sitemap index into its child sitemaps", async () => {
    const { readSitemap } = await import("./lib.mjs");
    const files = {
      "https://brewline.example/sitemap.xml": `<sitemapindex><sitemap><loc>https://brewline.example/sitemap_pages_1.xml?from=1&amp;to=9</loc></sitemap><sitemap><loc>https://brewline.example/sitemap_products_1.xml</loc></sitemap></sitemapindex>`,
      "https://brewline.example/sitemap_pages_1.xml?from=1&to=9": `<urlset><url><loc>https://brewline.example/pages/hours</loc></url></urlset>`,
      "https://brewline.example/sitemap_products_1.xml": `<urlset><url><loc> https://brewline.example/products/compact </loc></url></urlset>`,
    };
    const get = async (u) => files[u] ?? "";
    expect(await readSitemap("https://brewline.example/sitemap.xml", { get })).toEqual(["https://brewline.example/pages/hours", "https://brewline.example/products/compact"]);
    expect(await readSitemap("https://brewline.example/sitemap_pages_1.xml?from=1&to=9", { get })).toEqual(["https://brewline.example/pages/hours"]);
  });
});
