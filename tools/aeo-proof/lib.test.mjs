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
