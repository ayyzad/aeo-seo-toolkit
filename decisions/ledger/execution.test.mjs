import { describe, expect, it } from "vitest";
import { applyExecution, executionOf, pageExecution } from "./execution.mjs";

// Brewline's own hosts; the marketplace is where its listing is edited by a person.
const hosts = { siteHosts: ["brewline.example", "shop.brewline.example"], contentHosts: ["brewline.example"], manualHosts: ["marketplace.example"] };
const act = (kind, tactic, target = null, extra = {}) => ({ kind, tactic, target, ...extra });
const run = (a, extra = {}) => executionOf(a, { hosts, ...extra });

describe("execution: where a page lives", () => {
  it("blog posts on a host with a content store are content edits", () => {
    expect(pageExecution("https://brewline.example/blog/best-espresso-machines-2026", hosts)).toBe("content-edit");
  });
  it("every other path on our hosts is code, including the blog index and hosts without posts", () => {
    expect(pageExecution("https://brewline.example/warranty", hosts)).toBe("code");
    expect(pageExecution("https://brewline.example", hosts)).toBe("code");
    expect(pageExecution("https://brewline.example/blog", hosts)).toBe("code");
    expect(pageExecution("https://www.brewline.example/machines", hosts)).toBe("code");
    expect(pageExecution("https://shop.brewline.example/blog/x", hosts)).toBe("code");
  });
  it("listings on a marketplace are manual; other people's pages are not ours to edit", () => {
    expect(pageExecution("https://marketplace.example/brewline-compact", hosts)).toBe("manual");
    expect(pageExecution("https://coffeereview.example/best-home-espresso-machines", hosts)).toBe(null);
  });
});

describe("execution: one category per action", () => {
  it("follows the tactic when the tactic decides it", () => {
    expect(run(act("outreach", "list-row-pitch", "https://coffeereview.example/x")).execution).toBe("agent-drafts-person-sends");
    expect(run(act("outreach", "directory-listing", "https://directory.example")).execution).toBe("agent-drafts-person-sends");
    expect(run(act("community", "own-video", "https://youtube.com")).execution).toBe("manual");
    expect(run(act("technical", "indexing", "https://brewline.example/sitemap.xml")).execution).toBe("dashboard-api");
    expect(run(act("technical", "llms-txt", "https://brewline.example/llms.txt")).execution).toBe("code");
    expect(run(act("page_edit", "schema-markup")).execution).toBe("code");
  });
  it("follows the page for edits to pages that exist", () => {
    expect(run(act("meta", "title-and-description", "https://brewline.example/blog/x")).execution).toBe("content-edit");
    expect(run(act("accuracy", "claim-fix", "https://brewline.example/warranty")).execution).toBe("code");
    expect(run(act("page_edit", "direct-answer-opener", "https://marketplace.example/brewline-compact")).execution).toBe("manual");
  });
  it("uses the page the work was done on when the target now redirects", () => {
    expect(run(act("content", "refresh", "https://brewline.example/machines", { originalTarget: "https://brewline.example/blog/descaling-guide" })).execution).toBe("content-edit");
  });
  it("new posts are drafted and rewritten; a new route on our site is code", () => {
    expect(run(act("new_page", "alternatives-page")).execution).toBe("draft-and-rewrite");
    expect(run(act("new_page", "explainer", "https://brewline.example/blog/how-to-descale-a-machine")).execution).toBe("draft-and-rewrite");
    expect(run(act("new_page", "data-page", "https://brewline.example/data/pull-times")).execution).toBe("code");
  });
  it("is mixed when the pages span code and the content store, or are not named", () => {
    expect(run(act("accuracy", "fact-box", "https://brewline.example/warranty", { alsoOn: ["https://brewline.example/blog/x"] }))).toEqual({ execution: "mixed", parts: ["code", "content-edit"] });
    expect(run(act("accuracy", "fact-box"))).toEqual({ execution: "mixed", parts: [] });
  });
  it("marks experiments that only re-check a trend as watch-only", () => {
    expect(run({ kind: "content", tactic: null, source: "experiment", sourceRef: "w-1" }, { watchRefs: ["w-1"] }).execution).toBe("watch-only");
  });
  it("never overwrites a category a person set", () => {
    const a = act("accuracy", "fact-box", null, { execution: "code", executionBy: "person" });
    expect(applyExecution(a)).toBe(false);
    expect(a.execution).toBe("code");
  });
});
