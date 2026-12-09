// Which of the ontology's decisions become new ledger actions. Pure, so it can be tested without
// keys or files.
//
// - below the score threshold, or without a kind and tactic (informational): skip
// - the ledger check marked it as evidence for an action it already has: fold
// - the same work is already in the ledger: update that action (never counts against the cap)
// - otherwise add it, at most `maxPer` new actions per tactic per run, best first

/**
 * @param {Array<{ kind?: string, tactic?: string, score: number, ledger?: { actionId: string, fold?: boolean } }>} decisions
 * @param {{ existingFor: (d: any) => any, minScore?: number, maxPer?: number }} opts
 * @returns {Array<{ d: any, step: "skip" | "fold" | "update" | "add" | "cap", existing?: any }>}
 */
export function planSync(decisions, { existingFor, minScore = 0.45, maxPer = 8 }) {
  const added = {};
  const plan = [];
  for (const d of [...decisions].sort((a, b) => b.score - a.score)) {
    if (!d.kind || !d.tactic || d.score < minScore) {
      plan.push({ d, step: "skip" });
      continue;
    }
    if (d.ledger?.fold) {
      plan.push({ d, step: "fold" });
      continue;
    }
    const existing = existingFor(d);
    if (existing) {
      plan.push({ d, step: "update", existing });
      continue;
    }
    const kt = `${d.kind}/${d.tactic}`;
    if ((added[kt] ?? 0) >= maxPer) {
      plan.push({ d, step: "cap" });
      continue;
    }
    added[kt] = (added[kt] ?? 0) + 1;
    plan.push({ d, step: "add" });
  }
  return plan;
}
