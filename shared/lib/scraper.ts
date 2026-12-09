import { scrapePage as scrapeWithFirecrawl } from './firecrawl.js';
import type { ScrapedPage } from '../pipeline/types.js';

export async function scrapePage(url: string): Promise<ScrapedPage | null> {
  try {
    const result = await scrapeWithFirecrawl(url);
    if (result) return result;
  } catch (err: any) {
    console.log(`    Warning: Firecrawl failed for ${url}: ${err.message}`);
  }

  return null;
}
