/**
 * A human writes every published body. The pipeline writes its draft to the site's drafts
 * folder (`draftsDirFor(site)`, default `sites/<id>/drafts`) as one Markdown file, a person
 * rewrites the body there and sets `status: ready`, and the rest of the pipeline reads it
 * back. These are the pure pieces of that round trip: the file format, its parser, and the
 * check that the body was actually rewritten. File IO lives in the handoff and rewrite stages.
 */

import type { SiteConfig } from '../../shared/sites/types.js';
import type { ContentBrief, PipelineRun } from '../../shared/pipeline/types.js';

/** Everything below this line in a draft file is the article body. */
export const BODY_MARKER =
  '%% Everything below this line is the article body. Rewrite it in your own words; the toolkit publishes it as written and only adds links and a FAQ around it. %%';

/** A draft is published only after a person sets this in the file's frontmatter. */
export const READY_STATUS = 'ready';
export const DRAFT_STATUS = 'draft';

/**
 * Share of the LLM draft's sentences that may survive verbatim. Above it the
 * rewrite stage refuses, because the point of the rewrite is that Google never
 * sees model prose. Kept-on-purpose lines (a statistic, a list item) fit well
 * under it; an unedited section does not.
 */
export const MAX_RETAINED_SHARE = 0.3;

/** A filename every file system, shell and notes app handles: no slashes, colons or wikilink brackets. */
export function draftFileName(title: string, runId: number): string {
  const clean = title
    .replace(/[\\/:*?"<>|#^[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90)
    .trim();
  return `${clean || 'Untitled'} (run ${runId}).md`;
}

/** Planning fields a queue entry may carry. */
export interface TopicPlan {
  audience?: string;
  tier?: string;
  fit?: string;
  angle?: string;
  linkTo?: string;
  serpNote?: string;
  peopleAlsoAsk?: string[];
}

export interface DraftInput {
  site: SiteConfig;
  run: PipelineRun;
  brief: ContentBrief;
  body: string;
  plan?: TopicPlan;
}

/** YAML scalar that survives a notes app's property editor (it may drop the quotes on save). */
function yamlString(value: string): string {
  return JSON.stringify(value.replace(/\s+/g, ' ').trim());
}

function calloutLines(heading: string, lines: string[]): string[] {
  const kept = lines.filter((l) => l.trim().length > 0);
  if (kept.length === 0) return [];
  return [`> **${heading}**`, ...kept.map((l) => `> ${l}`), '>'];
}

/** Render the draft file: frontmatter, the brief as a collapsed callout, then the body. */
export function renderDraft({ site, run, brief, body, plan }: DraftInput): string {
  const props = [
    '---',
    `site: ${site.id}`,
    `run: ${run.id}`,
    `status: ${DRAFT_STATUS}`,
    `title: ${yamlString(brief.title)}`,
    `excerpt: ${yamlString(brief.excerpt)}`,
    `keyword: ${yamlString(brief.targetKeyword)}`,
    `type: ${run.type}`,
    `cluster: ${run.clusterId ?? 'none'}`,
    `role: ${run.clusterRole}`,
    'tags: [blog-draft]',
    '---',
  ];

  const who = [
    plan?.audience ? `Audience: ${plan.audience}` : '',
    plan?.tier ? `Tier: ${plan.tier}` : '',
    plan?.fit ? `Fit: ${plan.fit}` : '',
  ].filter(Boolean);

  const brief_ = [
    `> [!note]- Brief for "${brief.title}"`,
    '> Read this, rewrite the body below in your own words, then set `status: ready` in the frontmatter.',
    '>',
    ...calloutLines('Who it is for', who.length ? [who.join(' | ')] : []),
    ...calloutLines('Angle', [plan?.angle ?? '', brief.uniqueAngle]),
    ...calloutLines('Search intent', [brief.serpIntent ?? '', plan?.serpNote ?? '']),
    ...calloutLines('Link to', plan?.linkTo ? [plan.linkTo] : []),
    ...calloutLines('Outline', (brief.headingOutline ?? []).map((h) => `- ${h}`)),
    ...calloutLines('Key takeaways', (brief.keyTakeaways ?? []).map((t) => `- ${t}`)),
    ...calloutLines('Questions people ask', (plan?.peopleAlsoAsk ?? []).map((q) => `- ${q}`)),
    ...calloutLines('What ranking pages miss', (brief.competitorGaps ?? []).map((g) => `- ${g}`)),
    ...calloutLines(
      'Facts with sources',
      (brief.citableFacts ?? []).map((f) => `- ${f.fact} [${f.sourceTitle || 'source'}](${f.sourceUrl})`),
    ),
    ...calloutLines(
      'Posts in this series',
      (brief.siblingContext ?? []).map((s) => `- [${s.title}](/blog/${s.slug})`),
    ),
    ...calloutLines('Related keywords', [(brief.lsiKeywords ?? []).join(', ')]),
    '> **When you are done**',
    `> Set \`status: ready\`, then run \`npm run finish -- --site ${site.id}\`. Links, the FAQ and the publish step happen then. Keep the markdown links you want; the toolkit adds missing series links without changing your words.`,
  ];

  return [...props, '', ...brief_, '', BODY_MARKER, '', body.trim(), ''].join('\n');
}

export interface ParsedDraft {
  props: Record<string, string>;
  body: string;
}

function unquote(raw: string): string {
  const v = raw.trim();
  if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) {
    try {
      return JSON.parse(v);
    } catch {
      return v.slice(1, -1);
    }
  }
  if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) return v.slice(1, -1).replace(/''/g, "'");
  return v;
}

/**
 * Parse a draft file back. Reads flat `key: value` frontmatter only (the keys
 * this module writes), then everything after BODY_MARKER, minus `%% comments %%`.
 */
export function parseDraft(text: string): ParsedDraft {
  const normalized = text.replace(/\r\n/g, '\n');
  const props: Record<string, string> = {};
  let rest = normalized;

  const fm = /^---\n([\s\S]*?)\n---\n?/.exec(normalized);
  if (fm) {
    for (const line of fm[1].split('\n')) {
      const m = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
      if (m) props[m[1]] = unquote(m[2]);
    }
    rest = normalized.slice(fm[0].length);
  }

  const markerAt = rest.indexOf(BODY_MARKER);
  if (markerAt === -1) {
    throw new Error(
      'The body marker line is missing from the draft, so the toolkit cannot tell the brief from the body. Put this line back directly above the article body:\n' +
        BODY_MARKER,
    );
  }
  const body = rest
    .slice(markerAt + BODY_MARKER.length)
    .replace(/%%[\s\S]*?%%/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { props, body };
}

/** Problems that would publish badly; each one stops the rewrite stage. */
export function bodyProblems(body: string): string[] {
  const problems: string[] = [];
  if (body.length < 200) problems.push('The body is nearly empty.');
  if (/\[\[[^\]]+\]\]/.test(body)) {
    problems.push('The body contains [[wikilinks]]; the site cannot resolve them. Use markdown links like [text](/blog/slug).');
  }
  if (/!\[\[[^\]]+\]\]/.test(body)) problems.push('The body has a wikilink embed (![[...]]); the site cannot resolve it. Use a markdown image or remove it.');
  if (/^#\s/m.test(body)) problems.push('The body has an H1 (# heading); the title is the H1. Start sections at ##.');
  return problems;
}

/** Lowercase, link markup reduced to its text, punctuation and whitespace flattened. */
function normalizeProse(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`>]/g, ' ')
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[^a-z0-9'%$.\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Body sentences long enough to be prose, not headings or fragments. */
export function proseSentences(markdown: string, minWords = 6): string[] {
  const text = markdown
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .join('\n');
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map(normalizeProse)
    .map((s) => s.replace(/\.$/, '').trim())
    .filter((s) => s.split(' ').length >= minWords);
}

/** The draft's sentences that appear unchanged in the rewrite, and their share of the draft. */
export function retainedFromDraft(draft: string, rewrite: string): { share: number; sentences: string[] } {
  const draftSentences = proseSentences(draft);
  if (draftSentences.length === 0) return { share: 0, sentences: [] };
  const haystack = normalizeProse(rewrite.split('\n').filter((l) => !/^\s*#/.test(l)).join(' '));
  const kept = draftSentences.filter((s) => haystack.includes(s));
  return { share: kept.length / draftSentences.length, sentences: kept };
}
