import type { AeoIntel } from '../../shared/pipeline/types.js';
import type { TargetKeywordScore } from '../../shared/keyword-intel/metrics.js';

export interface ArticleTarget {
  keywords: string;
  questions: string;
  contentType: string;
  clusterRole: 'hub' | 'spoke';
  clusterId: string;
  focusQueries: string[];
  themeId: string;
  aeoIntel: AeoIntel;
  similarity?: number;
  /** Labs volume/KD/intent for the target's phrases. */
  keywordScore?: TargetKeywordScore;
  /** Organic hostnames from the coverage SERP (used for overlap clustering). */
  serpHosts?: string[];
  /** Questions of SERP-overlap siblings that were merged into this target. */
  mergedFrom?: string[];
}

export interface HydrateConfig {
  similarityThreshold: number;
}

export const DEFAULT_CONFIG: HydrateConfig = {
  similarityThreshold: 0.4,
};
