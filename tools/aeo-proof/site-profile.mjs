// What the AEO analysis needs to know about a site: its URL, what counts as naming it, the brands
// engines compare it with, the pages that say what is true, and the copy rules the writer follows.
// analyze.mjs and live-check.mjs read only this.
//
// Nothing here is per-site code. The profile is built from the site's own data:
//   - sites/<id>/site.config.ts           display name, domain, about, neverName
//   - sites/<id>/ontology/maps/brands.json  the own brand (aliases, domains, what it is confused
//                                          with) and the competitors (names, aliases, domains)
//   - sites/<id>/ontology/maps/facts.json   the facts the claims are checked against
// A site that needs different wording drops an optional sites/<id>/aeo-profile.json beside its
// config; any key in it overrides the same key of the built profile (corpusPaths, claimTopics,
// questionKind, usLine, copyRules, newPageRules, technicalHint, factsFile, ownListing as a regex
// string).

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getSite } from "../../shared/sites/registry.ts";

const ROOT = join(import.meta.dirname, "../..");
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** The site's profile. canonical = loadCanonical(site), for the brand names, domains and facts. */
export function profileOf(site, canonical) {
  const cfg = getSite(site);
  const brands = canonical?.brands ?? [];
  const own = brands.find((b) => b.role === "own");
  const rivals = brands.filter((b) => b.role === "competitor");
  const name = cfg.displayName;
  // Aliases a reader would not guess from the name ("GH" is Grindhouse).
  const aliasNotes = rivals.flatMap((b) => (b.aliases ?? []).filter((a) => !norm(b.name).includes(norm(a)) && !norm(a).includes(norm(b.name)) && !a.includes(".")).map((a) => `"${a}" is ${b.name}`));
  const confusions = (own?.notConfusedWith ?? []).map((c) => c.name);
  const ownNames = [...new Set([name, ...(own?.aliases ?? []), ...(own?.domains ?? [])].map((n) => n.toLowerCase()))];
  const ownRe = new RegExp(ownNames.map(esc).join("|"), "i");
  const factSections = [...new Set((canonical?.facts ?? []).map((f) => f.section).filter(Boolean))];

  const profile = {
    site,
    url: `https://${cfg.domain}`,
    name,
    short: "Own",
    team: `${name}'s`,
    // The key the reader returns its findings under, and the prefix of the writer's evidence fields.
    key: "own",
    questionKind: `a buyer's question in the category ${name} sells into (${cfg.about})`,
    brandsLine: `Canonical spellings: ${name}${rivals.length ? `, ${rivals.map((b) => b.name).join(", ")}` : ""}.${aliasNotes.length ? ` ${aliasNotes.join("; ")}.` : ""}`,
    usLine: `"${name}" means the brand at ${cfg.domain}.${confusions.length ? ` It does NOT cover ${confusions.join(", ")}. If the answer describes one of those as the ${name} asked about, or says it cannot find a product called ${name}, set own.named to false and still record that statement as a claim.` : ""}`,
    claimTopics: factSections.length ? `${factSections.join(", ").toLowerCase()}, price, availability, ratings, comparisons` : "what it makes or does, what it costs, who it is for, warranty and support, availability, ratings, comparisons",
    // Answers and pages are matched on our own names and domains.
    namedInAnswer: ownRe,
    namedOnPage: ownRe,
    ownHosts: own?.domains?.length ? own.domains : [cfg.domain],
    // A third-party listing of our product (a marketplace page), matched by URL; none by default.
    ownListing: null,
    competitorHosts: rivals.flatMap((b) => b.domains ?? []),
    // Pages on our own site that state what is true, fetched as markdown next to the home page.
    corpusPaths: ["llms.txt"],
    factsFile: null, // else the registry's facts.json, when it has any
    verify: {
      outdated: `outdated = was true once or is old wording.`,
      offMessage: `off_message = true but something ${name} does not say publicly.`,
      severity: `severity high = what ${name} sells, what it costs, its warranty or terms, or describing a different product as ${name}: anything that would make a buyer's expectation wrong.`,
      phraseExample: `e.g. \\"one-year warranty\\"`,
    },
    others: "other products",
    vendorHosts: Object.fromEntries(brands.flatMap((b) => (b.domains ?? []).filter((d) => !d.includes("/")).map((d) => [d, b.name]))),
    copyRules: `Product facts in suggested copy come only from the truth corpus. Never state a fact the corpus does not carry. ${cfg.neverName?.length ? `Our own pages never name these competitors: ${cfg.neverName.join(", ")}: so no "<rival> alternatives" or "${name} vs <rival>" page, and no rival named in copy for our site. Pitching an editor to add ${name} to their list is fine.` : ""}`.trim(),
    newPageRules: cfg.neverName?.length
      ? `New pages: use formatsThatWinForTheirOwner to choose the format, but never a page named after a competitor: a question that names rivals is won by a category or use-case page that names none.`
      : `New pages: use formatsThatWinForTheirOwner to choose the format (e.g. an alternatives page when vendors' own alternatives pages get their owner recommended). For each rival in rivalsAskedAboutWhereOwnIsNotRecommended without one of our pages, consider a "<rival> alternatives" page.`,
    technicalHint: confusions.length ? `entity confusion with other products named ${name} (${confusions.join(", ")})` : "entity confusion and crawler access",
    pageSystem: `You read one web page that AI assistants cite when answering buyers' questions in this category: ${cfg.about} Return JSON only:
{"page_kind":"list|single_product|help|news|other","about_product":"the one product the page is about, or null","products_in_order":["names of products/services the page lists, in order"],"format":{"year_in_title":bool,"comparison_table":bool,"per_product_pricing":bool,"verdict_per_product":bool,"faq":bool,"updated_date":"date the page says it was updated, or null"},"why_it_gets_cited":"one sentence: what about this page makes it easy to quote"}
page_kind: "list" = the page itself compares or ranks several products or services (a best-of list, an alternatives roundup, a comparison table) so an editor could add one more; "single_product" = it is about one product (a review, a directory profile, a vendor's product or pricing page), even when it shows similar products at the side; "help" = a company's help, support or FAQ article; "news" = a news story; "other" = anything else, including a how-to guide or article that lists no products.
about_product: for single_product and help, the product the page is about; otherwise null.
products_in_order: the products or services the page itself lists or compares, in order. Leave out sidebars, ads and footers.`,
  };

  const overrideFile = join(ROOT, "sites", site, "aeo-profile.json");
  if (existsSync(overrideFile)) {
    const o = JSON.parse(readFileSync(overrideFile, "utf8"));
    if (typeof o.ownListing === "string") o.ownListing = new RegExp(o.ownListing, "i");
    Object.assign(profile, o);
  }
  return profile;
}
