import { describe, expect, it } from "vitest";
import { ownTextClaims, quadrantOf, systemPrompt } from "./priority.mjs";

const MIS = [
  { id: "one-year-warranty", label: "Brewline offers a one-year warranty", severity: "high", phrases: ["one-year warranty", "12-month warranty"] },
  { id: "names-supplier", label: "Names the grinder supplier", severity: "low", phrases: ["acme burrs"] },
];
const pitch = (text) => ({ kind: "outreach", status: "sent", brief: { text } });

describe("ownTextClaims: wrong claims in text we wrote or sent", () => {
  it("finds a claim a pitch brief makes", () => {
    const hits = ownTextClaims(pitch("Give the editor table-ready figures:\nCompact 28 cm body, descaling kits included, a one-year warranty, beans shipped within 7 days of roasting."), MIS);
    expect(hits.map((h) => h.misconception)).toEqual(["one-year-warranty"]);
    expect(hits[0].sentence).toContain("one-year warranty");
  });
  it("finds the claim even when the sentence also says something true", () => {
    expect(ownTextClaims(pitch("Brewline machines are 28 cm wide and come with a 12-month warranty."), MIS)).toHaveLength(1);
  });
  it("ignores questions, bans and reports of what engines say", () => {
    expect(ownTextClaims(pitch("- Which espresso machines have a one-year warranty?"), MIS)).toEqual([]);
    expect(ownTextClaims(pitch("Never write 'one-year warranty' or '12-month warranty'."), MIS)).toEqual([]);
    expect(ownTextClaims(pitch("8 wrong answers across chatgpt and gemini say there is a one-year warranty."), MIS)).toEqual([]);
    expect(ownTextClaims(pitch("Keep the ban on phrases like 'one-year warranty'."), MIS)).toEqual([]);
  });
  it("skips accuracy actions, which quote the claim they fix", () => {
    expect(ownTextClaims({ kind: "accuracy", brief: { text: "The machine has a one-year warranty." } }, MIS)).toEqual([]);
  });
  it("reads the writer's draft and the change we made too", () => {
    expect(ownTextClaims({ kind: "page_edit", draft: { details: ["Grinders use Acme Burrs."] } }, MIS)[0].misconception).toBe("names-supplier");
    expect(ownTextClaims({ kind: "page_edit", change: { what: "Added: every machine has a one-year warranty." } }, MIS)).toHaveLength(1);
  });
});

describe("prompt variants", () => {
  it("v3 turns scores into a quadrant", () => {
    expect(quadrantOf(5, 5)).toBe("urgent-important");
    expect(quadrantOf(4, 2)).toBe("important-not-urgent");
    expect(quadrantOf(2, 4)).toBe("urgent-not-important");
    expect(quadrantOf(1, 1)).toBe("not-important-not-urgent");
  });
  it("the default prompt carries the rules and asks for a rank", () => {
    const p = systemPrompt("example-site", "v2-rules", "2026-12-08");
    expect(p).toContain("medium or high severity");
    expect(p).toContain('"rank"');
  });
});
