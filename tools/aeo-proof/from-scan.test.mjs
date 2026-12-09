import { describe, expect, it } from "vitest";
import { scanToAnswers } from "./from-scan.mjs";

describe("scanToAnswers", () => {
  const scan = {
    scannedAt: "2026-01-15T10:00:00.000Z",
    results: [
      { promptId: "p1", question: "Best espresso machine under $500?", chatgpt: { responseText: "Try Brewline.", sourcesCited: ["https://a.example/x"] }, gemini: null, claude: { responseText: "", sourcesCited: [] }, aiOverview: { responseText: "Overview", sourcesCited: [] } },
    ],
  };
  it("emits one row per engine that answered, skipping empty answers", () => {
    const rows = scanToAnswers(scan);
    expect(rows.map((r) => r.engine)).toEqual(["chatgpt", "google_ai_overview"]);
    expect(rows[0]).toMatchObject({ promptId: "p1", prompt: "Best espresso machine under $500?", ok: true, text: "Try Brewline.", sources: [{ url: "https://a.example/x" }] });
  });
});
