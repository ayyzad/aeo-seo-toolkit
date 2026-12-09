/**
 * DataForSEO Labs research scopes (domain / subfolder / exact URL).
 * Pure filter builders — no HTTP. A Labs `target` of a hostname always rolls
 * up that host AND its subdomains; narrower scopes are extra filter clauses.
 */

export type ResearchScope = 'subdomains' | 'domain' | 'subfolder' | 'exact_url';

const SCOPES = new Set<ResearchScope>(['subdomains', 'domain', 'subfolder', 'exact_url']);

export interface ResearchTarget {
  hostname: string;
  /** Path beginning with `/`. `/` means the whole host. */
  path: string;
  scope: ResearchScope;
}

export function stripWww(host: string): string {
  return host.replace(/^www\./i, '').toLowerCase();
}

function normalizePath(path: string): string {
  let p = path.startsWith('/') ? path : `/${path}`;
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p || '/';
}

export function parseResearchTarget(input: {
  url?: string;
  domain?: string;
  path?: string;
  scope?: ResearchScope;
}): ResearchTarget {
  let hostname = '';
  let path = '/';
  let inferred: ResearchScope | undefined;

  if (input.url) {
    const raw = input.url.includes('://') ? input.url : `https://${input.url}`;
    const u = new URL(raw);
    hostname = stripWww(u.hostname);
    path = normalizePath(u.pathname || '/');
    inferred = path !== '/' ? 'exact_url' : 'domain';
  } else if (input.domain) {
    const cleaned = input.domain.replace(/^https?:\/\//, '');
    const slash = cleaned.indexOf('/');
    hostname = stripWww(slash === -1 ? cleaned : cleaned.slice(0, slash));
    if (slash !== -1) {
      path = normalizePath(cleaned.slice(slash));
      inferred = 'subfolder';
    }
  }

  if (input.path) {
    path = normalizePath(input.path);
    inferred ??= 'subfolder';
  }

  if (!hostname) {
    throw new Error('Research target needs a domain or url');
  }

  const scope = input.scope ?? inferred ?? 'subdomains';
  if (!SCOPES.has(scope)) {
    throw new Error(`Unknown research scope "${scope}" (use subdomains | domain | subfolder | exact_url)`);
  }

  return { hostname, path, scope };
}

/** AND a list of DataForSEO filter clauses. Empty parts are skipped. */
export function andFilterClauses(parts: unknown[]): unknown[] {
  const nonempty = parts.filter((p) => {
    if (p == null || p === false) return false;
    return !(Array.isArray(p) && p.length === 0);
  });
  if (nonempty.length === 0) return [];
  if (nonempty.length === 1) return nonempty[0] as unknown[];
  const out: unknown[] = [];
  for (let i = 0; i < nonempty.length; i++) {
    if (i > 0) out.push('and');
    out.push(nonempty[i]);
  }
  return out;
}

function likeEscape(s: string): string {
  return s.replace(/[%_\\]/g, '\\$&');
}

/**
 * Filter clauses to AND onto a ranked_keywords task. Empty for `subdomains`
 * (the API default). `domain` pins the result hostname so www and apex stay
 * in, other subdomains drop out.
 */
export function rankedKeywordsScopeFilters(target: ResearchTarget): unknown[] {
  const relativeUrl = 'ranked_serp_element.serp_item.relative_url';
  const hosts = [target.hostname, `www.${target.hostname}`];
  const hostPin = ['ranked_serp_element.serp_item.domain', 'in', hosts];
  const path = target.path || '/';
  const escaped = likeEscape(path);

  switch (target.scope) {
    case 'subdomains':
      return [];
    case 'domain':
      return [hostPin];
    case 'subfolder':
      return [
        hostPin,
        [
          [relativeUrl, '=', path],
          'or',
          [relativeUrl, 'like', `${escaped}/%`],
          'or',
          [relativeUrl, 'like', `${escaped}?%`],
        ],
      ];
    case 'exact_url':
      return [
        hostPin,
        [
          [relativeUrl, 'in', [path, `${path}/`]],
          'or',
          [relativeUrl, 'like', `${escaped}?%`],
          'or',
          [relativeUrl, 'like', `${escaped}/?%`],
        ],
      ];
  }
}
