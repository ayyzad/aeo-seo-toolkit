import natural from 'natural';
import type { ArticleTarget, HydrateConfig } from './types.js';

const tokenizer = new natural.WordTokenizer();
const stopwords = new Set(natural.stopwords);

const DOMAIN_STOPWORDS = new Set([
  'best', 'top', 'program', 'platform', 'users',
  'app', 'apps', 'company', 'companies', 'service', 'provider', 'brand', 'brands',
]);

function tokenize(text: string): string[] {
  return (tokenizer.tokenize(text.toLowerCase()) ?? [])
    .filter(w => w.length > 2 && !stopwords.has(w) && !DOMAIN_STOPWORDS.has(w));
}

export function jaccardSimilarity(a: string, b: string): number {
  const setA = new Set(tokenize(a));
  const setB = new Set(tokenize(b));
  if (setA.size === 0 && setB.size === 0) return 1;
  if (setA.size === 0 || setB.size === 0) return 0;

  let intersection = 0;
  for (const word of setA) {
    if (setB.has(word)) intersection++;
  }
  const union = new Set([...setA, ...setB]).size;
  return union > 0 ? intersection / union : 0;
}

export function tfidfCosineSimilarity(a: string, b: string, corpus: string[]): number {
  const tfidf = new natural.TfIdf();
  for (const doc of corpus) {
    tfidf.addDocument(doc.toLowerCase());
  }
  tfidf.addDocument(a.toLowerCase());
  tfidf.addDocument(b.toLowerCase());

  const idxA = corpus.length;
  const idxB = corpus.length + 1;

  const allTerms = new Set<string>();
  const vecA = new Map<string, number>();
  const vecB = new Map<string, number>();

  tfidf.listTerms(idxA).forEach((item: { term: string; tfidf: number }) => {
    allTerms.add(item.term);
    vecA.set(item.term, item.tfidf);
  });
  tfidf.listTerms(idxB).forEach((item: { term: string; tfidf: number }) => {
    allTerms.add(item.term);
    vecB.set(item.term, item.tfidf);
  });

  let dot = 0, magA = 0, magB = 0;
  for (const term of allTerms) {
    const a = vecA.get(term) ?? 0;
    const b = vecB.get(term) ?? 0;
    dot += a * b;
    magA += a * a;
    magB += b * b;
  }

  const magnitude = Math.sqrt(magA) * Math.sqrt(magB);
  return magnitude > 0 ? dot / magnitude : 0;
}

export function deduplicateCandidates(
  candidates: ArticleTarget[],
  existingQuestions: string[],
  config: HydrateConfig,
): ArticleTarget[] {
  const accepted: ArticleTarget[] = [];
  const corpus = [...existingQuestions];

  for (const candidate of candidates) {
    const compareAgainst = [
      ...existingQuestions,
      ...accepted.map(a => a.questions),
    ];

    let maxSim = 0;
    for (const existing of compareAgainst) {
      const jaccard = jaccardSimilarity(candidate.questions, existing);
      const cosine = tfidfCosineSimilarity(candidate.questions, existing, corpus);
      const score = Math.max(jaccard, cosine);
      if (score > maxSim) maxSim = score;
    }

    if (maxSim <= config.similarityThreshold) {
      accepted.push({ ...candidate, similarity: maxSim });
      corpus.push(candidate.questions);
    }
  }

  return accepted;
}
