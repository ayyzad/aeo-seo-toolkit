/**
 * Prefixed ontology identity — stable codes, never display titles.
 * @see ontology-generation skill: identity-bindings
 */

import {
  pageIdFromSlug,
  pageIdFromUrlOrPath,
  queryIdFromText,
  windowIdFromRange,
  type SiteId,
  type WindowId,
} from '../shared/seo/ids.js';

export {
  pageIdFromSlug,
  pageIdFromUrlOrPath,
  queryIdFromText,
  windowIdFromRange,
};
export type { SiteId, WindowId };

export type OntId = string;

export function siteOntId(siteId: string): OntId {
  return `site:${siteId}`;
}

export function brandOntId(slug: string): OntId {
  return `brand:${slug.toLowerCase().replace(/[^a-z0-9-]+/g, '-')}`;
}

export function pageOntId(siteId: string, pageId: string): OntId {
  const slug = pageIdFromSlug(pageId);
  return `page:${siteId}:${slug}`;
}

export function clusterOntId(siteId: string, clusterId: string): OntId {
  return `cluster:${siteId}:${clusterId}`;
}

export function intentOntId(queryText: string): OntId {
  const q = queryIdFromText(queryText);
  // encode spaces for single-token id safety
  return `intent:${encodeURIComponent(q)}`;
}

export function themeOntId(code: string): OntId {
  return `theme:${code}`;
}

export function assetOntId(source: string, nativeId: string): OntId {
  const safe = nativeId.replace(/[^a-zA-Z0-9._:-]+/g, '_').slice(0, 180);
  return `asset:${source}:${safe}`;
}

export function observationOntId(
  source: string,
  windowId: string,
  subjectOntId: string,
): OntId {
  return `obs:${source}:${windowId}:${subjectOntId.replace(/:/g, '.')}`;
}

export function opportunityOntId(
  type: string,
  subjectOntId: string,
  windowId: string,
): OntId {
  return `opp:${type}:${subjectOntId.replace(/:/g, '.')}:${windowId}`;
}

export function channelOntId(channel: string): OntId {
  return `channel:${channel.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-')}`;
}

export function facetOntId(kind: string, value: string): OntId {
  return `facet:${kind}/${value}`;
}

export function urlAssetId(url: string): string {
  try {
    const u = new URL(url);
    return `${u.hostname}${u.pathname}`.replace(/[^a-zA-Z0-9._/-]+/g, '_').slice(0, 160);
  } catch {
    return url.replace(/[^a-zA-Z0-9._/-]+/g, '_').slice(0, 160);
  }
}
