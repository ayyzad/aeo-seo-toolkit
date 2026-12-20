import { describe, expect, it } from "vitest";
import { prepareManual, upsert } from "./ledger.mjs";

const page = "https://brewline.example/guides/best-home-espresso-machines";
const fix = (why) => ({ kind: "accuracy", tactic: "claim-fix", title: "Fix a claim", target: page, why, evidence: [why], createdAt: "2026-12-11" });
const log = (ledger, input) => {
  const { merging } = prepareManual(ledger, input, "2026-12-11");
  return { merging, ...upsert(ledger, input, { source: "manual" }) };
};

describe("ledger log: hand-logged work", () => {
  it("a fix on a page whose earlier fix already shipped is a new attempt, and leaves the old one alone", () => {
    const ledger = { site: "example-site", actions: [] };
    const old = upsert(ledger, { ...fix("'two-year warranty' in the table"), status: "done", doneAt: "2026-12-08" }).action;
    const before = JSON.stringify(old);
    const r = log(ledger, fix("Steamwell discontinued the model"));
    expect(r.result).toBe("added");
    expect(r.action.id).not.toBe(old.id);
    expect(r.action.attemptOf).toBe("2026-12-11");
    expect(r.action.why).toBe("Steamwell discontinued the model");
    expect(JSON.stringify(old)).toBe(before);
  });

  it("logging open work keeps the analysis's why and evidence", () => {
    const ledger = { site: "example-site", actions: [] };
    const open = upsert(ledger, fix("from the AEO run")).action;
    const r = log(ledger, fix("did it by hand"));
    expect(r.merging).toBe(true);
    expect(r.action.id).toBe(open.id);
    expect(r.action.why).toBe("from the AEO run");
    expect(r.action.evidence).toEqual(["from the AEO run"]);
  });
});
