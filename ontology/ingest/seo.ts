import { loadClusters } from '../../shared/lib/cluster-registry.js';
import {
  clusterOntId,
  observationOntId,
  pageOntId,
  intentOntId,
  themeOntId,
  pageIdFromSlug,
} from '../ids.js';
import type { GraphBuilder } from '../graph.js';
import type { OntologyMaps } from '../maps.js';
import { matchThemes } from '../maps.js';
import type { SeoSnapshot } from '../../shared/seo/types.js';

export function ingestSeoSnapshot(
  g: GraphBuilder,
  siteId: string,
  snap: SeoSnapshot,
  maps: OntologyMaps,
): void {
  const windowId = snap.meta.window.id;

  // Clusters
  try {
    for (const c of loadClusters(siteId)) {
      const cid = clusterOntId(siteId, c.id);
      g.ensure(cid, 'Cluster', c.title, {
        clusterId: c.id,
        targetKeyword: c.targetKeyword,
        hubSlug: c.hubSlug,
        status: c.status,
      });
      g.link('childOf', cid, `site:${siteId}`);

      if (c.hubSlug) {
        const pid = pageOntId(siteId, c.hubSlug);
        g.ensure(pid, 'Page', c.hubSlug, {
          pageId: pageIdFromSlug(c.hubSlug),
          clusterId: c.id,
          clusterRole: 'hub',
        });
        g.link('childOf', pid, cid);
      }
      for (const s of c.spokes) {
        const pid = pageOntId(siteId, s.slug);
        g.ensure(pid, 'Page', s.slug, {
          pageId: pageIdFromSlug(s.slug),
          clusterId: c.id,
          clusterRole: 'spoke',
        });
        g.link('childOf', pid, cid);
      }
    }
  } catch {
    /* no clusters */
  }

  for (const obs of snap.pages) {
    const slug = pageIdFromSlug(obs.page.id);
    if (!slug) continue;
    const pid = pageOntId(siteId, slug);
    g.ensure(pid, 'Page', slug, {
      pageId: slug,
      path: obs.page.path,
      url: obs.page.url,
      clusterId: obs.page.clusterId,
    });

    if (obs.gsc) {
      const oid = observationOntId('gsc', windowId, pid);
      g.ensure(oid, 'Observation', `GSC ${slug}`, {
        source: 'gsc',
        windowId,
        metrics: {
          impressions: obs.gsc.impressions,
          clicks: obs.gsc.clicks,
          ctr: obs.gsc.ctr,
          position: obs.gsc.position,
        },
      });
      g.link('about', oid, pid);
    }

    if (obs.ga4) {
      const oid = observationOntId('ga4', windowId, pid);
      g.ensure(oid, 'Observation', `GA4 ${slug}`, {
        source: 'ga4',
        windowId,
        metrics: {
          sessions: obs.ga4.sessions,
          engagedSessions: obs.ga4.engagedSessions,
          engagementRate: obs.ga4.engagementRate,
          bounceRate: obs.ga4.bounceRate,
          keyEvents: obs.ga4.keyEvents,
          avgSessionDuration: obs.ga4.avgSessionDuration,
        },
      });
      g.link('about', oid, pid);
    }

    // The all-channel conversion join (GA4 primary key event): the vendor-neutral names the
    // conversion-gap rule reads. An attribution connector writes the same names under its own source.
    if (obs.conversions) {
      const oid = observationOntId('ga4-conversions', windowId, pid);
      g.ensure(oid, 'Observation', `Conversions ${slug}`, {
        source: 'ga4',
        windowId,
        conversionEvent: obs.conversions.event,
        conversionsReliable: snap.meta.conversion?.reliable === true,
        metrics: {
          allChannelSessions: obs.conversions.allChannelSessions,
          conversions: obs.conversions.conversions,
        },
      });
      g.link('about', oid, pid);
    }
  }

  // Query shape → intents
  if (snap.queryShape) {
    for (const [shape, bucket] of Object.entries(snap.queryShape.byShape)) {
      // bucket doesn't include query text in summary form — skip detailed intents
      void shape;
      void bucket;
    }
  }

  // Theme pages from slug keywords
  for (const obs of snap.pages) {
    const slug = pageIdFromSlug(obs.page.id);
    if (!slug) continue;
    const themes = matchThemes(maps, slug.replace(/-/g, ' '));
    const pid = pageOntId(siteId, slug);
    for (const code of themes) {
      const tid = themeOntId(code);
      if (g.has(tid)) g.link('expressesTheme', pid, tid);
    }
  }

  void intentOntId;
}
