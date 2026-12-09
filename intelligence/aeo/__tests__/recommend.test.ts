import { describe, it, expect } from 'vitest';
import { buildBrandMatcher, summarizeBrandMentions, type BrandSpec } from '../brands.js';
import { alternativeSubjects, normalizeRecommended, untrackedRecommended } from '../recommend.js';
import { buildSegmentMetrics, buildSnapshot, generateMarkdownReport, type ScanResult } from '../report.js';
import { citesOwnDomain } from '../accuracy.js';
import { extractClaudeOutput } from '../citations.js';

const brewline: BrandSpec[] = [
  { name: 'Brewline', role: 'own', aliases: ['brewline'], domains: ['brewline.example'], legacyDomains: ['brewline.old.example'] },
  { name: 'Cuppa & Co', role: 'competitor', aliases: ['cuppa & co', 'cuppa'], domains: ['cuppa.example'], ambiguousWords: ['cuppa'] },
  { name: 'Steamwell', role: 'competitor', aliases: ['steamwell'], domains: ['steamwell.example'] },
  { name: 'Grindhouse', role: 'competitor', aliases: ['grindhouse'], domains: ['grindhouse.example'] },
];
const matchers = brewline.map(buildBrandMatcher);

describe('normalizeRecommended', () => {
  it('canonicalizes aliases, keeps untracked names, drops duplicates', () => {
    expect(normalizeRecommended(['Cuppa', 'Steamwell', 'Baratza', 'cuppa & co', 42, ''], 'best home espresso machines', matchers)).toEqual([
      'Cuppa & Co',
      'Steamwell',
      'Baratza',
    ]);
  });

  it('never recommends the subject of an "alternatives to X" question', () => {
    const q = 'What are the best alternatives to Cuppa & Co for a small kitchen?';
    expect(alternativeSubjects(q)).toEqual(['cuppa & co']);
    expect(normalizeRecommended(['Cuppa & Co', 'Steamwell', 'Grindhouse'], q, matchers)).toEqual(['Steamwell', 'Grindhouse']);
    expect(normalizeRecommended(['Steamwell', 'Grindhouse', 'Baratza'], 'What are good alternatives to the Steamwell and Grindhouse brands?', matchers)).toEqual([
      'Baratza',
    ]);
  });

  it('treats a non-list as no picks', () => {
    expect(normalizeRecommended(undefined, 'q', matchers)).toEqual([]);
  });
});

describe('untrackedRecommended', () => {
  it('counts once per answer and keeps names picked in 2+ answers', () => {
    const lists = [['Steamwell', 'Baratza', 'Baratza'], ['Rancilio', 'baratza'], ['Rancilio'], undefined, ['Gaggia']];
    expect(untrackedRecommended(lists, ['Brewline', 'Steamwell'])).toEqual([
      { name: 'Baratza', answers: 2 },
      { name: 'Rancilio', answers: 2 },
    ]);
  });
});

const pr = (o: Partial<NonNullable<ScanResult['chatgpt']>> = {}) => ({
  mentionsOwn: false,
  competitorsMentioned: [],
  sourcesCited: [],
  responseText: 'text',
  citesOwnDomain: false,
  accuracy: 'n/a' as const,
  ...o,
});

const base = (o: Partial<ScanResult>): ScanResult => ({
  promptId: 'p',
  question: 'q',
  contentType: 'c',
  clusterId: 'c',
  brandAxis: 'unbranded',
  intent: 'commercial',
  journey: 'compare',
  claim: 'category-leader',
  chatgpt: null,
  gemini: null,
  citationGap: 'high',
  sentiment: 'absent',
  mentionsOwn: false,
  citesOwnDomain: false,
  accuracy: 'n/a',
  gapClass: 'list-miss',
  ...o,
});

describe('recommendation metrics', () => {
  const results: ScanResult[] = [
    base({
      promptId: 'a',
      words: 'category',
      chatgpt: pr({ mentionsOwn: true, recommended: ['Brewline', 'Steamwell'] }),
      gemini: pr({ recommended: ['Steamwell'] }),
      claude: pr({ recommended: ['Baratza'] }),
      mentionsOwn: true,
      recommendedOwn: true,
    }),
    base({
      promptId: 'b',
      words: 'buyer',
      // Named in a warning only: a mention, not a recommendation.
      chatgpt: pr({ mentionsOwn: true, recommended: ['Cuppa & Co', 'Baratza'] }),
      gemini: pr({ recommended: [] }),
      claude: pr({ recommended: ['Brewline', 'Baratza'] }),
      mentionsOwn: true,
      recommendedOwn: false,
    }),
    base({ promptId: 'c', gemini: pr() }),
  ];
  const snap = buildSnapshot(results, { brandName: 'Brewline', trackedBrands: ['Brewline', 'Cuppa & Co', 'Steamwell'] });

  it('separates recommended from mentioned', () => {
    expect(snap.ownVisibility).toBeCloseTo(2 / 3);
    expect(snap.recommendation?.promptRate).toBeCloseTo(0.5);
    expect(snap.recommendation?.classifiedAnswers).toBe(4);
    expect(snap.recommendation?.firstPlace).toBe(1);
    expect(snap.recommendation?.byEngine.chatgpt).toBeCloseTo(0.5);
    expect(snap.recommendation?.byEngine.gemini).toBe(0);
    expect(snap.recommendation?.byEngine.claude).toBeCloseTo(0.5);
    // Picks across chat answers: Brewline 1, Steamwell 2, Cuppa 1, Baratza 1 → 5 total.
    expect(snap.recommendation?.shareOfVoice['Steamwell']).toBeCloseTo(2 / 5);
  });

  it('keeps Claude out of the ChatGPT|Gemini baseline and lists untracked picks', () => {
    expect(snap.ownVisibilityByLlm.claude).toBe(0);
    expect(snap.claudeAnswered).toBe(2);
    expect(snap.untrackedCompetitors).toEqual([{ name: 'Baratza', answers: 3 }]);
  });

  it('splits rates by category vs buyer words, leaving untagged prompts out', () => {
    const seg = buildSegmentMetrics(results);
    expect(seg.byWords?.category).toMatchObject({ n: 1, mentionRate: 1, recommendedRate: 1 });
    expect(seg.byWords?.buyer).toMatchObject({ n: 1, mentionRate: 1, recommendedRate: 0 });
    expect(buildSegmentMetrics([base({ gemini: pr() })]).byWords).toBeUndefined();
  });

  it('renders the new report sections', () => {
    const md = generateMarkdownReport('example-site', snap, null);
    expect(md).toContain('## Recommended, not just mentioned');
    expect(md).toContain("## Competitors you don't track");
    expect(md).toContain('### Category words vs buyer words');
    expect(md).toContain('Claude=');
  });

  it('omits recommendation fields when nothing was classified', () => {
    const plain = buildSnapshot([base({ gemini: pr({ mentionsOwn: true }), mentionsOwn: true })]);
    expect(plain.recommendation).toBeUndefined();
    expect(plain.untrackedCompetitors).toBeUndefined();
  });
});

describe('name-collision guard', () => {
  const own: BrandSpec[] = [
    {
      name: 'Brewline',
      role: 'own',
      aliases: ['brewline'],
      domains: ['brewline.example'],
      notConfusedWith: [
        { name: 'Brewline Brewery', terms: ['brewery', 'taproom'] },
        { name: 'Brewline Studio (video production)', terms: ['video production'], domains: ['studio.example/brewline'] },
      ],
    },
    { name: 'Steamwell', role: 'competitor', aliases: ['steamwell', 'steamwell co'], domains: ['steamwell.example'] },
  ];
  const m = own.map(buildBrandMatcher);

  it('drops a mention in a sentence about a same-name company and names it', () => {
    const s = summarizeBrandMentions('Brewline is a craft brewery and taproom in Leeds. Steamwell sells espresso machines.', m);
    expect(s.mentionsOwn).toBe(false);
    expect(s.confusedWith).toEqual(['Brewline Brewery']);
    expect(s.competitors).toEqual(['Steamwell']);
  });

  it('matches confuser domains too', () => {
    const s = summarizeBrandMentions('Brewline makes films (https://studio.example/brewline).', m);
    expect(s.mentionsOwn).toBe(false);
    expect(s.confusedWith).toEqual(['Brewline Studio (video production)']);
  });

  it('still counts our own mention elsewhere in the answer', () => {
    const s = summarizeBrandMentions('Brewline pours at the local taproom.\nBrewline sells compact espresso machines for home baristas.', m);
    expect(s.mentionsOwn).toBe(true);
    expect(s.confusedWith).toEqual(['Brewline Brewery']);
  });

  it('a retired domain is never an own citation, but is detectable', () => {
    const urls = ['https://www.brewline.old.example/terms'];
    expect(citesOwnDomain(urls, ['brewline.example'])).toBe(false);
    expect(citesOwnDomain(urls, brewline[0].legacyDomains)).toBe(true);
  });
});

describe('extractClaudeOutput', () => {
  it('takes citations from text blocks, not the full search result list', () => {
    const out = extractClaudeOutput([
      { type: 'server_tool_use', id: 'x', name: 'web_search', input: { query: 'q' } },
      {
        type: 'web_search_tool_result',
        content: [
          { type: 'web_search_result', url: 'https://steamwell.example/blog', title: 'Steamwell' },
          { type: 'web_search_result', url: 'https://other.com', title: 'Other' },
        ],
      },
      { type: 'text', text: 'Steamwell is the easiest. ', citations: [{ type: 'web_search_result_location', url: 'https://steamwell.example/blog', title: 'Steamwell', cited_text: '...' }] },
      { type: 'text', text: 'Pair it with a grinder.' },
    ]);
    expect(out.text).toBe('Steamwell is the easiest. Pair it with a grinder.');
    expect(out.citations.map((c) => c.url)).toEqual(['https://steamwell.example/blog']);
    expect(out.citations[0].domain).toBe('steamwell.example');
    expect(out.attributions).toEqual([{ text: 'Steamwell is the easiest.', urls: ['https://steamwell.example/blog'] }]);
  });

  it('falls back to search results when nothing is cited, and ignores a search error object', () => {
    const out = extractClaudeOutput([
      { type: 'web_search_tool_result', content: { type: 'web_search_tool_result_error', error_code: 'max_uses_exceeded' } },
      { type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: 'https://www.finder.com/x', title: 'Finder' }] },
      { type: 'text', text: 'Answer.' },
    ]);
    expect(out.citations).toEqual([{ url: 'https://www.finder.com/x', title: 'Finder', domain: 'finder.com' }]);
  });
});
