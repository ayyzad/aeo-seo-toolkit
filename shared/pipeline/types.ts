import type { SiteConfig } from '../sites/types.js';

/** Article type is now a free-form string driven by each site's config. */
export type ArticleType = string;

export interface GenerateOptions {
  type: ArticleType;
  site: string;
  keywords?: string;
  questions?: string;
  products?: string[];
  brands?: string[];
  topics?: string;
  author: string;
  dryRun: boolean;
  verbose: boolean;
  aeoIntel?: AeoIntel;
  clusterId?: string;
  clusterRole?: string;
  /** Let the rewrite stage accept a body that keeps more of the LLM draft verbatim than it normally allows. */
  acceptRetained?: boolean;
}

export interface BraindumpOptions {
  site: string;
  file?: string;
  type?: string;
  author?: string;
  dryRun: boolean;
  verbose: boolean;
  clusterId?: string;
  clusterRole?: string;
}

export type StageName =
  | 'research'
  | 'brief'
  | 'article'
  | 'brand-insert'
  | 'handoff'
  | 'rewrite'
  | 'links'
  | 'verify'
  | 'faq'
  | 'publish';

/**
 * A human writes every published body. Stages up to `handoff` produce a draft and
 * write it to the site's drafts folder as a Markdown file; the run then waits.
 * `rewrite` reads the edited text back once the file's `status` is `ready`, and
 * every stage after it may add links and structure around that text but never
 * rewords it.
 */
export const STAGE_ORDER: StageName[] = [
  'research',
  'brief',
  'article',
  'brand-insert',
  'handoff',
  'rewrite',
  'links',
  'verify',
  'faq',
  'publish',
];

export interface PipelineRun {
  id: number;
  site: string;
  type: ArticleType;
  keywords: string | null;
  questions: string | null;
  products: string | null;
  brands: string | null;
  topics: string | null;
  clusterId: string | null;
  clusterRole: 'hub' | 'spoke' | 'standalone';
  author: string;
  status: 'running' | 'awaiting-rewrite' | 'completed' | 'failed';
  lastCompletedStage: StageName | null;
  errorMessage: string | null;
  aeoIntel?: AeoIntel | null;
  createdAt: string;
  updatedAt: string;
}

export interface SerpResult {
  title: string;
  url: string;
  snippet: string;
  position: number;
}

export interface SerpData {
  organic: SerpResult[];
  peopleAlsoAsk: string[];
  relatedSearches: string[];
}

export interface ScrapedPage {
  url: string;
  title: string;
  markdown: string;
}

export interface SupplementarySearch {
  claim: string;
  serp: SerpData;
  scrapedPages: ScrapedPage[];
}

export interface ResearchData {
  serp: SerpData;
  scrapedPages: ScrapedPage[];
  query: string;
  supplementarySearches?: SupplementarySearch[];
}

export interface CitableFact {
  fact: string;
  sourceUrl: string;
  sourceTitle: string;
}

export interface ContentBrief {
  title: string;
  targetKeyword: string;
  lsiKeywords: string[];
  excerpt: string;
  headingOutline: string[];
  keyTakeaways?: string[];
  uniqueAngle: string;
  competitorGaps: string[];
  citableFacts: CitableFact[];
  serpIntent: string;
  serpCategory: string;
  clusterId: string | null;
  clusterRole: string | null;
  siblingContext: SiblingContext[];
}

export interface SiblingContext {
  title: string;
  slug: string;
  targetKeyword: string;
}

export interface FaqItem {
  question: string;
  answer: string;
}

export interface FramingAnalysis {
  preserved: string[];
  dropped: string[];
  added: string[];
  distorted: string[];
}

export interface WritingGuidance {
  suggestedAngle: string;
  framingToPreserve: string[];
  framingToRecover: string[];
  competitorCounterpoints: string[];
  llmOptimizationNotes: string[];
}

export interface AeoIntel {
  gapTheme: string;
  dominantCompetitors: string[];
  llmAngles: string[];
  framingAnalysis: FramingAnalysis;
  writingGuidance: WritingGuidance;
}

export interface VerifyReport {
  /** Checkable claims found (name + quantity, no link) */
  claims: number;
  cited: Array<{ sentence: string; url: string; via: 'research' | 'exa' | 'serp' }>;
  uncited: string[];
  suspect: Array<{ claim: string; severity: 'high' | 'medium'; reason: string }>;
  /** Set when the fact-check call failed — the uncited claims are unreviewed. */
  factCheckError?: string;
}

export interface ArticleData {
  runId: number;
  brief: ContentBrief | null;
  articleMarkdown: string | null;
  researchData: ResearchData | null;
  faq: FaqItem[] | null;
  sanityDocId: string | null;
  braindump: string | null;
  braindumpAngle: string | null;
  claimsToVerify: string[] | null;
  verifyReport?: VerifyReport | null;
  /** The draft file written to the site's drafts folder for the human rewrite. */
  draftPath?: string | null;
  /** The LLM draft as handed off, kept to measure how much of it the rewrite retained. */
  draftMarkdown?: string | null;
}

export interface StageContext {
  run: PipelineRun;
  article: ArticleData;
  options: GenerateOptions;
  site: SiteConfig;
  brandKit: any;
  knowledgeBase: any;
}
