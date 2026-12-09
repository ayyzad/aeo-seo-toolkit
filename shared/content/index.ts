import { resolve } from 'node:path';
import { getSiteDir } from '../sites/registry.js';
import type { SiteConfig } from '../sites/types.js';
import { MarkdownContentStore } from './markdown-store.js';
import type { ContentStore } from './types.js';

export * from './types.js';
export { MarkdownContentStore, parsePost, serializePost } from './markdown-store.js';

/** The content store for a site, chosen by `site.output.kind`. */
export async function getContentStore(site: SiteConfig): Promise<ContentStore> {
  if (site.output.kind === 'markdown') {
    return new MarkdownContentStore(resolve(getSiteDir(site.id), site.output.dir ?? 'content'));
  }
  // Loaded lazily so a Markdown-only install never imports the Sanity SDK.
  const { SanityContentStore } = await import('./sanity-store.js');
  return new SanityContentStore(site.output);
}

/** Where drafts waiting for a human rewrite are written. */
export function draftsDirFor(site: SiteConfig): string {
  return resolve(getSiteDir(site.id), site.draftsDir ?? 'drafts');
}
