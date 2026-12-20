import { describe, expect, it } from "vitest";
import { byRank, staleSuggestions, upsert } from "./ledger.mjs";

const page = (p) => `https://brewline.example${p}`;
const decision = (id, title, target, type = "aeo-gap") => ({ id, type, kind: "accuracy", tactic: "claim-fix", title, target: page(target) });
const inputOf = (d) => ({ sourceRef: d.id, kind: d.kind, tactic: d.tactic, title: d.title, target: d.target, promptIds: [] });
const add = (ledger, d) => upsert(ledger, inputOf(d), { source: `ontology:${d.type}` }).action;

describe("sync-ontology: suggestions the decisions no longer back", () => {
  const warranty = decision("d1", "Fix the warranty claim", "/machines");
  const hours = decision("d2", "Mark Saturday as closed", "/visit");
  const gift = decision("d3", "Complete the gift card's Product data", "/products/gift-card", "product-gap");

  it("retires an untouched suggestion when a new run stops finding the problem", () => {
    const ledger = { site: "example-site", actions: [] };
    add(ledger, warranty);
    const stale = add(ledger, hours);
    const report = { seedsLoaded: ["aeo"], decisions: [warranty], suppressed: [] };
    expect(staleSuggestions(ledger, report, inputOf).map((a) => a.id)).toEqual([stale.id]);
  });

  it("keeps work someone acted on, and work a held-back decision still backs", () => {
    const ledger = { site: "example-site", actions: [] };
    add(ledger, warranty).status = "in_progress";
    add(ledger, hours);
    const report = { seedsLoaded: ["aeo"], decisions: [], suppressed: [{ decision: hours, reason: "already tracked" }] };
    expect(staleSuggestions(ledger, report, inputOf)).toEqual([]);
  });

  it("judges a type only when its seed was loaded for the run", () => {
    const ledger = { site: "example-site", actions: [] };
    add(ledger, hours);
    const stale = add(ledger, gift);
    const report = { seedsLoaded: ["store"], decisions: [], suppressed: [] };
    expect(staleSuggestions(ledger, report, inputOf).map((a) => a.id)).toEqual([stale.id]);
  });
});

describe("ledger list order", () => {
  it("puts a set priority first, then impact and score, then the oldest", () => {
    const rows = [
      { id: "low", impact: "low", createdAt: "2026-12-01" },
      { id: "medium-best", impact: "medium", score: 0.62, createdAt: "2026-12-11" },
      { id: "medium-new", impact: "medium", createdAt: "2026-12-10" },
      { id: "medium-old", impact: "medium", createdAt: "2026-12-02" },
      { id: "high", impact: "high", createdAt: "2026-12-12" },
      { id: "prioritised", impact: "low", priority: "urgent-important", createdAt: "2026-12-12" },
    ];
    expect([...rows].sort(byRank).map((r) => r.id)).toEqual(["prioritised", "high", "medium-best", "medium-old", "medium-new", "low"]);
  });
});
