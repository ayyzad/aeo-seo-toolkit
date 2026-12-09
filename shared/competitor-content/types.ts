export interface CompetitorContentConfig {
  /** Results per Exa query */
  maxResultsPerQuery: number;
  /**
   * Optional Firecrawl deep-fetch for hits that Exa returned without body text.
   * Prefer leaving false — Exa searchAndContents usually includes text.
   */
  firecrawlFallback: boolean;
  maxFirecrawlPages: number;
  /**
   * Semantic / natural-language queries about competitor content & category narrative.
   * Not limited to blogs — help centers, changelogs, landing pages, press, etc.
   */
  queries: string[];
  /**
   * Competitor brands — used to build “content from {brand}” style queries
   * and to tag hits when domain matches.
   */
  competitors: Array<{
    name: string;
    /** Domains they control (for includeDomains filters + tagging) */
    domains?: string[];
  }>;
  /** Always exclude these noise domains from discovery */
  excludeDomains: string[];
  /** Prefer content published in the last N days (0 = any time) */
  recentDays: number;
}

export interface CompetitorPage {
  url: string;
  domain: string;
  title: string;
  snippet?: string;
  query: string;
  /** Matched competitor name if domain or title maps */
  competitor?: string;
  publishedDate?: string;
  /** Body text from Exa (or Firecrawl fallback) */
  markdown?: string;
  hasContent: boolean;
  contentSource?: 'exa' | 'firecrawl';
  signals: {
    /** Codes of the site's ontology themes (ontology/maps/themes.json) this page's text matches. */
    themes: string[];
    wordCount: number;
  };
}

export interface CompetitorContentSnapshot {
  meta: {
    siteId: string;
    generatedAt: string;
    source: 'exa' | 'exa+firecrawl';
    schemaVersion: 2;
    queriesRun: number;
    pagesDiscovered: number;
    pagesWithContent: number;
  };
  pages: CompetitorPage[];
  byDomain: Record<string, number>;
  byCompetitor: Record<string, number>;
  angles: string[];
}
