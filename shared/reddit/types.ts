export type RedditSearchMode =
  /** Keyword searches only inside configured subreddits (restrict_sr=1). Default. */
  | 'subreddit-restricted'
  /** Legacy: global Reddit search (noisier). */
  | 'global';

export interface RedditIntelConfig {
  /** Retired: the Apify actor id. Reddit now goes through Firecrawl (ScrapeCreators); ignored. */
  actor?: string;
  maxItemsPerSearch: number;
  brandTerms: string[];
  competitorTerms: string[];
  painPointQueries: string[];
  /**
   * Phrases that mark a thread as on-topic when it names no brand or competitor. Items with
   * none of them (and no brand/competitor hit) are dropped as noise. Empty keeps everything.
   */
  categoryMarkers?: string[];
  /**
   * Curated shortlist — hot feeds + restricted keyword search stay inside these.
   * Do not treat as “search all of Reddit.”
   */
  subreddits: string[];
  subredditSort?: string;
  subredditMaxItems?: number;
  /** How brand/competitor/pain keyword searches are scoped. Default subreddit-restricted. */
  searchMode?: RedditSearchMode;
  /**
   * Cap how many subreddits get keyword search URLs per query chunk
   * (avoids N_queries × N_subs explosions). Default 8.
   */
  maxSearchSubs?: number;
  /**
   * Comment threads fetched per run (1 Firecrawl credit each): the posts with the most comments
   * that name the brand or a competitor. Default 5; 0 turns comment collection off.
   */
  maxCommentThreads?: number;
}

export interface RedditItem {
  id: string;
  type: 'post' | 'comment' | 'unknown';
  title?: string;
  body: string;
  url?: string;
  subreddit?: string;
  author?: string;
  score: number;
  numComments: number;
  createdAt?: string;
  /** Matched brand terms (lowercase) */
  brandHits: string[];
  /** Matched competitor terms */
  competitorHits: string[];
  /** Which search/subreddit produced this */
  source: string;
}

export type RedditSignalKind =
  | 'brand-mention'
  | 'competitor-mention'
  | 'pain-point'
  | 'opportunity-angle';

export interface RedditSignal {
  kind: RedditSignalKind;
  summary: string;
  itemId: string;
  url?: string;
  subreddit?: string;
  score: number;
  terms: string[];
}

export interface RedditSnapshot {
  meta: {
    siteId: string;
    generatedAt: string;
    /** 'apify' in snapshots written before the move to Firecrawl. */
    source: 'apify' | 'firecrawl';
    schemaVersion: 1;
    searchesRun: number;
    itemsCollected: number;
  };
  items: RedditItem[];
  signals: RedditSignal[];
  rollup: {
    brandMentions: number;
    competitorMentions: number;
    byCompetitor: Record<string, number>;
    bySubreddit: Record<string, number>;
    topPainPhrases: string[];
  };
}
