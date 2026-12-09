// The brand index's pure pieces: which cited site carries a brand's name, and how the registry is
// written. Kept apart from brand-index.mjs, which loads the API clients (and the .env) on import.

import { normText } from "../../ontology/canonical";

export const token = (s) => normText(s).replace(/[^a-z0-9]/g, "");
/** The registrable name of a host: steamwell.co → steamwell, help.steamwell.example → steamwell, x.co.uk → x. */
export function hostName(host) {
  const parts = host.replace(/^www\./, "").split(".");
  if (parts.length >= 3 && parts.at(-1).length === 2 && ["co", "com", "org", "net", "ac"].includes(parts.at(-2))) return parts.at(-3);
  return parts.length >= 2 ? parts.at(-2) : parts[0];
}
/** The registrable domain: docs.storesight.com → storesight.com (classify() covers subdomains). */
export function regDomain(host) {
  const parts = host.replace(/^www\./, "").split(".");
  const n = parts.length >= 3 && parts.at(-1).length === 2 && ["co", "com", "org", "net", "ac"].includes(parts.at(-2)) ? 3 : 2;
  return parts.slice(-n).join(".");
}
/**
 * A host carries a brand's name: the same name, or (names of 7+ letters) the name inside it
 * (getbrewline ⊃ brewline). Shorter names must match exactly: "cuppa" is inside cuppacorp.
 */
export const hostCarries = (host, name) => {
  const h = hostName(host).replace(/[^a-z0-9]/g, "");
  const t = token(name.replace(/\.(ai|io|com|co|app|net|org|xyz)$/i, "")); // "Alloy.ai" → alloy
  return t.length >= 4 && (h === t || (t.length >= 7 && h.includes(t)));
};

/** Same layout as the hand-written registry: one field per line, short arrays inline. */
export const formatRegistry = (o) =>
  JSON.stringify(o, null, 2).replace(
    /\[\s*\n\s*((?:"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?|true|false|null)(?:,\s*\n\s*(?:"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?|true|false|null))*)\s*\n\s*\]/g,
    (_m, inner) => "[" + inner.split(/,\s*\n\s*/).join(", ") + "]",
  ) + "\n";
