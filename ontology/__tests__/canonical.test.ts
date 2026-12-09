import { describe, expect, it } from 'vitest';
import { canonEngine, canonPage, canonPrompt, closest, loadCanonical, matchMisconceptions, normText, UnknownLabelError, validateLabels } from '../canonical.js';
import { synthesizeAeoDecisions, type AeoSeed } from '../../decisions/rules/aeo.js';

const c = loadCanonical('example-site');

describe('canonical names', () => {
  it('maps every source’s engine name onto one id and refuses unknown ones', () => {
    expect(canonEngine('bing-ai-mode')).toBe('copilot');
    expect(canonEngine('aiOverview')).toBe('google_ai_overview');
    expect(canonEngine('ai-mode')).toBe('google_ai_mode');
    expect(() => canonEngine('chatgtp')).toThrow(UnknownLabelError);
    expect(() => canonEngine('chatgtp')).toThrow(/did you mean "chatgpt"/);
  });

  it('follows a redirect so a consolidated page keeps its history', () => {
    expect(canonPage(c, 'https://www.brewline.example/shop/?utm_source=x')).toBe(
      'https://brewline.example/machines',
    );
  });

  it('finds a prompt by its source id, its text, or a rewording of the text', () => {
    const p = c.prompts.find((x) => x.sources.curated && x.tier !== 'archived')!;
    expect(canonPrompt(c, { source: `curated:${p.sources.curated}` })).toBe(p.id);
    expect(canonPrompt(c, { text: p.text.toUpperCase() + '  ' })).toBe(p.id);
    expect(canonPrompt(c, { text: 'a prompt nobody registered' })).toBeNull();
    expect(new Set(c.prompts.map((x) => x.id)).size).toBe(c.prompts.length);
  });

  it('names a misconception the same way however an engine words it', () => {
    expect(matchMisconceptions(c, 'Brewline comes with a one-year warranty')).toContain('one-year-warranty');
    expect(matchMisconceptions(c, 'Every machine has a 12-month warranty')).toContain('one-year-warranty');
    expect(matchMisconceptions(c, 'Brewline has a two-year warranty')).toEqual([]);
    expect(matchMisconceptions(c, 'Brewline sells a capsule machine')).toContain('capsule-machine');
  });

  it('flags labels that are not in the registry, with the nearest one', () => {
    const problems = validateLabels(c, { engine: 'gemni', misconceptions: ['one-year-warrantee'], brands: ['Steamwell'] });
    expect(problems.join(' ')).toMatch(/gemini/);
    expect(problems.join(' ')).toMatch(/one-year-warranty/);
    expect(problems.join(' ')).not.toMatch(/Steamwell/);
    expect(closest(['steamwell', 'grindhouse'], 'steamwel')).toBe('steamwell');
    expect(normText(' Best  espresso-machines? ')).toBe('best espresso machines');
  });
});

describe('AEO decisions', () => {
  const seed: AeoSeed = {
    schemaVersion: 1,
    site: 'example-site',
    runAt: '2026-12-07T00:00:00Z',
    source: 'test',
    answers: 300,
    engines: { copilot: { answers: 49, ownNamedPct: 8, ownCitedPct: 0 }, chatgpt: { answers: 49, ownNamedPct: 14, ownCitedPct: 16 } },
    prompts: [],
    pages: [
      { url: 'https://coffeereview.example/list', type: 'third_party', citations: 20, ownNamed: 2, ownRecommended: 1, rivalFirst: 15, prompts: [], live: { mentionsOwn: false, productsInOrder: ['Steamwell', 'Grindhouse', 'Cuppa & Co'], pageKind: 'list' } },
      { url: 'https://named-us.example/list', type: 'third_party', citations: 20, ownNamed: 2, ownRecommended: 1, rivalFirst: 15, prompts: [], live: { mentionsOwn: true, productsInOrder: [], pageKind: 'list' } },
      { url: 'https://tiny.example/list', type: 'third_party', citations: 2, ownNamed: 0, ownRecommended: 0, rivalFirst: 2, prompts: [], live: null },
      { url: 'https://brewline.example/warranty', type: 'own', citations: 10, ownNamed: 6, ownRecommended: 3, rivalFirst: 6, prompts: [], live: null },
    ],
    misconceptions: [{ id: 'one-year-warranty', answers: 5, engines: ['gemini'], claims: ['one-year warranty'], ownPagesStatingIt: ['https://brewline.example/warranty'] }],
    formats: {},
    technical: { robotsBlocksAiBots: [], ownPagesCitedNeverInSitemap: [] },
  };
  const ds = synthesizeAeoDecisions(seed, c, 'Brewline');
  const by = (kind: string) => ds.filter((d) => d.kind === kind);

  it('pitches cited lists that leave us off, not ones that already name us or are barely cited', () => {
    expect(by('outreach').map((d) => d.target)).toEqual(['https://coffeereview.example/list']);
  });
  it('fixes our own page that still states a misconception, and edits a page where rivals win', () => {
    const fix = ds.find((d) => d.tactic === 'claim-fix');
    expect(fix?.target).toBe('https://brewline.example/warranty');
    expect(fix?.kind).toBe('accuracy');
    expect(by('page_edit').some((d) => d.tactic === 'direct-answer-opener')).toBe(true);
  });
  it('flags an engine that never cites us', () => {
    expect(by('technical').map((d) => d.subjectId)).toEqual(['engine:copilot']);
  });
});
