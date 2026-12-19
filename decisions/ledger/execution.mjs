// Who or what carries an action out, set by a fixed rule from what the ledger already records:
// the action's tactic and the pages it touches. No model call, so the same action always gets the
// same answer and the whole ledger can be re-tagged in one run. A category a person set by hand
// (executionBy: "person") is never overwritten by the rule.
//
// Pure: no env, no file reads, so vitest can load it (execution.test.mjs).

export const EXECUTIONS = {
  code: "Code: a pull request in the site's repo, then a deploy",
  "content-edit": "Content edit: a change to an existing post in the content store, no deploy",
  "draft-and-rewrite": "New content: the engine drafts, a person rewrites the body, the engine publishes",
  "agent-drafts-person-sends": "An agent writes it; a person sends or posts it from their own account",
  manual: "Only a person can do it",
  "dashboard-api": "Settings in an outside service (Search Console, Bing, IndexNow), sometimes by API",
  "watch-only": "Nothing changes; a trend to re-check",
  mixed: "Spans more than one of the above, or the pages are not named yet",
};

// Where pages live is per site, so it is passed in (ledger.mjs builds it from the site's config and
// brands): `siteHosts` are our own hosts, where any path is a route in the site's code except a
// /blog/ post, which is edited in the content store; `contentHosts` are the own hosts that have such
// posts (default: all of them); `manualHosts` are third-party hosts where our listing is edited by a
// person (a marketplace page, a store listing).
const BY_TACTIC = {
  "list-row-pitch": "agent-drafts-person-sends",
  "review-request": "agent-drafts-person-sends",
  // The agent writes the listing kit; a person creates the account and submits.
  "directory-listing": "agent-drafts-person-sends",
  "guest-content": "agent-drafts-person-sends",
  "correction-request": "agent-drafts-person-sends",
  "disclosed-reply": "agent-drafts-person-sends",
  "creator-pitch": "agent-drafts-person-sends",
  "own-video": "manual",
  indexing: "dashboard-api",
  "llms-txt": "code",
  sitemap: "code",
  redirect: "code",
  "crawler-access": "code",
  "schema-markup": "code",
  // A Merchant Center (or marketplace) product feed: settings in an outside service.
  "product-feed": "dashboard-api",
};

const hostOf = (url) => {
  try {
    return new URL(/^https?:\/\//.test(url) ? url : `https://${url}`).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
};
const pathOf = (url) => {
  try {
    return new URL(/^https?:\/\//.test(url) ? url : `https://${url}`).pathname;
  } catch {
    return "/";
  }
};

/** What changing this one page takes: code, content-edit, manual, or null for someone else's page. */
export function pageExecution(url, { siteHosts = [], contentHosts = siteHosts, manualHosts = [] } = {}) {
  const host = hostOf(url);
  if (!host) return null;
  if (manualHosts.includes(host)) return "manual";
  if (!siteHosts.includes(host)) return null;
  if (contentHosts.includes(host) && /^\/blog\/./.test(pathOf(url))) return "content-edit";
  return "code";
}

/**
 * The execution category for one action: { execution, parts? }. `parts` lists the categories a
 * mixed action spans; an empty list means its pages are not named yet.
 * `watchRefs`: experiment ids whose kind is "watch" (re-checks where nothing was changed).
 * `hosts`: { siteHosts, contentHosts, manualHosts } as pageExecution takes them.
 */
export function executionOf(a, { watchRefs = [], hosts = {} } = {}) {
  if (a.source === "experiment" && watchRefs.includes(a.sourceRef)) return { execution: "watch-only" };
  if (a.tactic && BY_TACTIC[a.tactic]) return { execution: BY_TACTIC[a.tactic] };
  // The page the work was done on: a target later redirected keeps its original (a blog post that
  // now 301s to a code page was still edited in the content store).
  const pages = [a.originalTarget ?? a.target, ...(a.alsoOn ?? [])].filter(Boolean);
  const onPages = pages.map((u) => pageExecution(u, hosts));
  // New content: a new post is drafted and rewritten; a new route on our site is code.
  if (a.kind === "new_page" || (a.kind === "content" && a.tactic === "new-spokes")) {
    return { execution: onPages.includes("code") ? "code" : "draft-and-rewrite" };
  }
  // Merging posts: the posts change in the content store and the old URL redirects in code.
  if (a.tactic === "consolidation-301") return { execution: "mixed", parts: ["code", "content-edit"] };
  // Everything else changes pages that exist: what it takes follows from where they live.
  const kinds = [...new Set(onPages.filter(Boolean))];
  if (kinds.length === 1) return { execution: kinds[0] };
  return { execution: "mixed", parts: kinds.sort() };
}

/** Set the rule's category on an action, unless a person set one. Returns true when it changed. */
export function applyExecution(a, opts) {
  if (a.executionBy === "person") return false;
  const { execution, parts } = executionOf(a, opts);
  const before = JSON.stringify([a.execution, a.executionParts]);
  a.execution = execution;
  if (parts) a.executionParts = parts;
  else delete a.executionParts;
  a.executionBy = "rule";
  return JSON.stringify([a.execution, a.executionParts]) !== before;
}
