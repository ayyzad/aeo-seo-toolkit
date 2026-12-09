/**
 * App Store sources snapshot → Channel observations.
 *
 * Each Apple source type becomes a Channel (`app-store-search`,
 * `app-store-browse`, `app-store-web-referrer`, `app-store-app-referrer` …)
 * of class `app-store`, carrying first-time downloads, impressions and
 * product page views for the window. These sit beside the Singular website
 * channels: together they are where organic installs come from.
 *
 * No decisions are drawn from them yet — the first complete window arrives
 * after the analytics request has been running a week. A `degraded` snapshot
 * never reaches here (the command only promotes complete runs to latest.json).
 *
 * Read structurally, so shared/ does not import from intelligence/.
 */

import { channelOntId, observationOntId } from '../ids.js';
import type { GraphBuilder } from '../graph.js';

export interface AppStoreSeedShape {
  health: 'ok' | 'degraded';
  manifest: { window: { start: string; end: string } };
  sources: Array<{ source: string; firstTimeDownloads: number; redownloads: number; impressions: number; productPageViews: number }>;
}

/** "App Store search" → "app-store-search", "Web referrer" → "app-store-web-referrer". */
export function appStoreChannel(source: string): string {
  const slug = source.trim().toLowerCase().replace(/^app store\s+/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `app-store-${slug}`;
}

export function ingestAppStoreSnapshot(g: GraphBuilder, siteId: string, snap: AppStoreSeedShape): void {
  if (snap.health !== 'ok') return;
  const { start, end } = snap.manifest.window;
  const windowId = `${start}_${end}`;
  for (const s of snap.sources) {
    const name = appStoreChannel(s.source);
    const cid = channelOntId(name);
    g.ensure(cid, 'Channel', name, { channel: name, class: 'app-store', appleSource: s.source });
    g.link('childOf', cid, `site:${siteId}`);
    const oid = observationOntId('app-store', windowId, cid);
    g.ensure(oid, 'Observation', `App Store ${s.source}`, {
      source: 'app-store',
      windowId,
      metrics: {
        firstTimeDownloads: s.firstTimeDownloads,
        redownloads: s.redownloads,
        impressions: s.impressions,
        productPageViews: s.productPageViews,
      },
    });
    g.link('about', oid, cid);
  }
}
