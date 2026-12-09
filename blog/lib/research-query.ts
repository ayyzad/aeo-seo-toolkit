/**
 * Which query the research stage should search, and where.
 *
 * Braindump runs set `topics` for classification and join their extracted
 * questions with " | "; the stage used to treat any `topics` as "news mode"
 * and search Google News with the pipe-joined string.
 */

export interface ResearchRunInputs {
  keywords?: string | null;
  questions?: string | null;
  brands?: string | null;
  topics?: string | null;
}

export interface ResearchQueryPlan {
  query: string;
  /** Google News only when the run has nothing but brands/topics to go on. */
  news: boolean;
}

export function planResearchQuery(run: ResearchRunInputs, fallback: string): ResearchQueryPlan {
  const keywords = run.keywords?.trim() || '';
  const questions = run.questions?.trim() || '';
  const newsOnly = !!(run.brands || run.topics) && !keywords && !questions;

  if (newsOnly) {
    const parts = [run.brands, run.topics].filter(Boolean).map((p) => String(p).trim());
    return { query: parts.join(' ') || fallback, news: true };
  }

  // A multi-question field (braindumps) is an OR soup to Google — prefer the
  // extracted keywords, else the first question.
  if (questions.includes(' | ')) {
    const first = questions.split(' | ')[0].trim();
    return { query: keywords || first || fallback, news: false };
  }
  return { query: questions || keywords || fallback, news: false };
}

const SOCIAL_OR_UGC = ['reddit.com', 'twitter.com', 'x.com', 'facebook.com', 'quora.com', 'tiktok.com', 'youtube.com', 'instagram.com', 'pinterest.com', 'linkedin.com'];

/** Skip our own site and UGC/social hosts when picking pages to scrape for facts. */
export function isScrapeCandidate(url: string, ownDomains: string[] = []): boolean {
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return false;
  }
  if (ownDomains.some((d) => host === d.toLowerCase() || host.endsWith(`.${d.toLowerCase()}`))) return false;
  return !SOCIAL_OR_UGC.some((d) => host === d || host.endsWith(`.${d}`));
}
