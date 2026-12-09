import { describe, expect, it } from 'vitest';
import {
  BODY_MARKER,
  bodyProblems,
  draftFileName,
  parseDraft,
  renderDraft,
  retainedFromDraft,
} from '../draft-file.js';
import type { ContentBrief, PipelineRun } from '../../../shared/pipeline/types.js';
import type { SiteConfig } from '../../../shared/sites/types.js';

const site = { id: 'brewline', draftsDir: 'drafts' } as SiteConfig;
const run = { id: 12, type: 'guides', clusterId: 'espresso-basics', clusterRole: 'spoke' } as PipelineRun;
const brief: ContentBrief = {
  title: 'What is a "15-bar" pump? Espresso pressure: explained',
  targetKeyword: 'espresso machine pressure',
  lsiKeywords: ['15 bar pump', 'extraction pressure'],
  excerpt: 'How pump pressure shapes one shot of espresso.',
  headingOutline: ['What bar means', 'How pressure changes extraction'],
  uniqueAngle: 'Pull the same shot at 6, 9 and 12 bar and taste the difference.',
  competitorGaps: ['No one shows a side-by-side shot'],
  citableFacts: [{ fact: 'Most café machines extract at about 9 bar', sourceUrl: 'https://example.com/pressure', sourceTitle: 'Example' }],
  serpIntent: 'Definition',
  serpCategory: 'informational',
  clusterId: 'espresso-basics',
  clusterRole: 'spoke',
  siblingContext: [{ title: 'Espresso basics explained', slug: 'espresso-basics', targetKeyword: 'espresso basics' }],
};
const body = '## What bar means\n\nBar is the pressure the pump pushes water through the coffee puck at, and most café machines settle near nine.';

describe('draft file round trip', () => {
  it('renders properties, a collapsed brief and the body, and parses the body back', () => {
    const file = renderDraft({ site, run, brief, body, plan: { audience: 'both', angle: 'Walk a real shot', linkTo: '/resources/espresso' } });
    expect(file.startsWith('---\nsite: brewline\nrun: 12\nstatus: draft\n')).toBe(true);
    expect(file).toContain('> [!note]- Brief for');
    expect(file).toContain('Walk a real shot');
    expect(file).toContain('/resources/espresso');
    expect(file).toContain('[Example](https://example.com/pressure)');

    const parsed = parseDraft(file);
    expect(parsed.props.title).toBe(brief.title);
    expect(parsed.props.status).toBe('draft');
    expect(parsed.body).toBe(body);
  });

  it('reads frontmatter a notes app rewrote without quotes, and drops %% comments from the body', () => {
    const file = `---\nsite: brewline\nrun: 12\nstatus: ready\ntitle: My own title\n---\n\nbrief\n\n${BODY_MARKER}\n\n%% note to self %%\n${body}\n`;
    const parsed = parseDraft(file);
    expect(parsed.props.status).toBe('ready');
    expect(parsed.props.title).toBe('My own title');
    expect(parsed.body).toBe(body);
  });

  it('refuses a file whose body marker was deleted', () => {
    expect(() => parseDraft('---\nstatus: ready\n---\n\njust text')).toThrow(/body marker/);
  });
});

describe('draftFileName', () => {
  it('strips characters a file system or the shell cannot hold, and names the run', () => {
    expect(draftFileName('What is 9 bar? The "15-bar" myth: [explained]', 12)).toBe('What is 9 bar The 15-bar myth explained (run 12).md');
  });
});

describe('bodyProblems', () => {
  const long = 'A sentence of reasonable length about espresso pressure. '.repeat(6);
  it('passes a normal body', () => {
    expect(bodyProblems(`## Section\n\n${long}`)).toEqual([]);
  });
  it('flags wikilinks, embeds, an H1 and an empty body', () => {
    expect(bodyProblems(`# Title\n\n${long} [[Some note]] ![[image.png]]`)).toHaveLength(3);
    expect(bodyProblems('short')).toHaveLength(1);
  });
});

describe('retainedFromDraft', () => {
  const draft = [
    '## Intro',
    'Pump pressure decides how hard water is pushed through the coffee at the moment of extraction.',
    'Most home machines advertise fifteen bar even though the brew itself runs closer to nine.',
    'Most grinders price a single burr set at a fraction of the machine cost.',
  ].join('\n\n');

  it('is zero for a real rewrite', () => {
    const rewrite = 'When our pump pushes water through the puck it never reaches the number on the box, and that is fine. Nine is plenty.';
    expect(retainedFromDraft(draft, rewrite).share).toBe(0);
  });

  it('counts sentences kept word for word, ignoring link markup, case and headings', () => {
    const rewrite =
      'My own opening line about how we got here and why it matters.\n\nMost [home machines](https://example.com/machines) advertise fifteen bar even though the brew itself runs closer to nine.';
    const result = retainedFromDraft(draft, rewrite);
    expect(result.sentences).toHaveLength(1);
    expect(result.share).toBeCloseTo(1 / 3);
  });
});
