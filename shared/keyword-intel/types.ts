/**
 * Keyword intel snapshot (DataForSEO Labs) — written by npm run keyword-intel,
 * read by ontology ingest + intelligence synthesis.
 */

import type { DomainCompetitor, DomainOverview, RankedKeyword } from '../lib/dataforseo.js';

export interface DomainKeywordReport {
  name: string;
  domain: string;
  role: 'own' | 'competitor' | 'discovered';
  overview: DomainOverview | null;
  /** Raw top keywords from Labs (pre-filter) */
  keywords: RankedKeyword[];
  /** Category-relevant subset used for ontology + decisions */
  relevantKeywords?: RankedKeyword[];
  totalKeywordsInDb: number;
  costUsd: number;
}

export interface KeywordIntelSnapshot {
  meta: {
    siteId: string;
    generatedAt: string;
    source: 'dataforseo';
    schemaVersion: 1 | 2;
    totalCostUsd: number;
  };
  domains: DomainKeywordReport[];
  competitorsOf?: {
    target: string;
    competitors: DomainCompetitor[];
    costUsd: number;
  };
}
