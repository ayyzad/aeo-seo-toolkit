import { describe, expect, it } from "vitest";
import { formatRegistry, hostCarries, regDomain } from "./brand-names.mjs";

describe("brand index: which cited sites belong to a brand", () => {
  it("matches a site carrying the brand's name ", () => {
    expect(hostCarries("cuppaco.example", "Cuppa & Co")).toBe(true);
    expect(hostCarries("steamwell.co", "Steam Well")).toBe(true);
    expect(hostCarries("getgrindhouse.com", "Grindhouse")).toBe(true);
    expect(hostCarries("docs.steamwell.example", "Steamwell")).toBe(true);
    expect(hostCarries("roastly.ai", "Roastly.ai")).toBe(true);
  });
  it("needs an exact match for short names, which hide inside other words", () => {
    expect(hostCarries("beanrival.com", "Bean")).toBe(false);
    expect(hostCarries("foldapp.com", "Fold")).toBe(false);
    expect(hostCarries("coffeefinder.com", "Fin")).toBe(false);
  });
  it("keeps the registrable domain, so subdomains are covered once", () => {
    expect(regDomain("help.pricefy.io")).toBe("pricefy.io");
    expect(regDomain("www.example.co.uk")).toBe("example.co.uk");
  });
  it("writes the registry with short arrays inline, and is stable when run twice", () => {
    const registry = { brands: [{ slug: "steamwell", name: "Steamwell", role: "competitor", aliases: ["steamwell", "steam well"], domains: ["steamwell.example"] }] };
    const once = formatRegistry(registry);
    expect(once).toContain('"aliases": ["steamwell", "steam well"]');
    expect(formatRegistry(JSON.parse(once))).toBe(once);
  });
});
