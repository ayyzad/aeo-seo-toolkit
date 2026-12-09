// The site registry. `npm run setup` adds a line per site between the markers; you can also
// add one by hand: create sites/<id>/site.config.ts (copy sites/example-site), import it, list it.
import type { SiteConfig } from '../shared/sites/types.js';
import exampleSite from './example-site/site.config.js';
// <setup:imports>
// </setup:imports>

export const SITES: Record<string, SiteConfig> = {
  'example-site': exampleSite,
  // <setup:sites>
  // </setup:sites>
};
