import { describe, expect, it } from 'vitest';
import type { ClusterDef } from '../../../shared/lib/cluster-registry.js';
import { auditLinkGraph, auditMembership, extractLinks, type PostNode } from '../link-audit.js';

const node = (slug: string, outbound: string[] = []): PostNode => ({
  slug,
  title: slug,
  isDraft: false,
  clusterId: null,
  role: null,
  outbound: new Set(outbound),
  outboundNonBlog: new Set(),
  inbound: new Set(),
});

function graph(nodes: PostNode[]) {
  const m = new Map(nodes.map((n) => [n.slug, n]));
  for (const n of nodes) for (const t of n.outbound) m.get(t)?.inbound.add(n.slug);
  return m;
}

const cluster: ClusterDef = {
  id: 'espresso-basics',
  title: 'Espresso basics',
  targetKeyword: 'espresso basics',
  description: '',
  hubSlug: 'espresso-hub',
  spokes: [
    { slug: 'dial-in', anchorText: 'dial in' },
    { slug: 'grind-size', anchorText: 'grind size' },
  ],
  status: 'in-progress',
};

describe('extractLinks (Markdown bodies)', () => {
  it('collects internal blog and non-blog links, normalising same-site absolute URLs', () => {
    const md = [
      'See [dialing in](/blog/dial-in) and [the hub](https://brewline.example/blog/espresso-hub/#top).',
      'Also [shop](/shop), [Steamwell](https://steamwell.example/blog/x), and an image ![x](/blog/img.png).',
    ].join('\n');
    const { blog, nonBlog } = extractLinks(md, 'brewline.example');
    expect([...blog].sort()).toEqual(['dial-in', 'espresso-hub']);
    expect([...nonBlog]).toEqual(['/shop']);
  });

  it('repairs doubled parentheses and ignores mailto and bare anchors', () => {
    const { blog, nonBlog } = extractLinks('[a]((/blog/dial-in)) [b](mailto:x@brewline.example) [c](#top)', 'brewline.example');
    expect([...blog]).toEqual(['dial-in']);
    expect(nonBlog.size).toBe(0);
  });
});

describe('auditLinkGraph', () => {
  it('reports hub gaps, missing hub links, orphans, broken links and registry drift', () => {
    const nodes = graph([
      node('espresso-hub', ['dial-in']),
      node('dial-in', ['espresso-hub', 'grind-size', 'gone-post']),
      node('grind-size', []),
      node('lonely', []),
    ]);
    const r = auditLinkGraph(nodes, [cluster, { ...cluster, id: 'ghost', hubSlug: 'no-hub', spokes: [] }], { minSiblingLinks: 3 });
    expect(r.hubGaps).toEqual([{ clusterId: 'espresso-basics', hubSlug: 'espresso-hub', missingSpokes: ['grind-size'] }]);
    expect(r.missingHubLink).toEqual([{ slug: 'grind-size', clusterId: 'espresso-basics', hubSlug: 'espresso-hub' }]);
    expect(r.orphans.map((o) => o.slug)).toEqual(['lonely']);
    expect(r.brokenLinks).toEqual([{ from: 'dial-in', to: 'gone-post' }]);
    expect(r.registryDrift).toEqual([{ clusterId: 'ghost', slug: 'no-hub', role: 'hub' }]);
    // a 2-spoke cluster can have at most 1 sibling link, so the target is capped at 1
    expect(r.thinSpokes).toEqual([{ slug: 'grind-size', clusterId: 'espresso-basics', siblingLinks: 0, target: 1 }]);
    expect(r.totals).toEqual({ posts: 4, internalLinks: 4, clusters: 2 });
  });
});

describe('auditMembership', () => {
  it('finds posts the store clusters but the registry does not, and the reverse', () => {
    const drift = auditMembership(
      [
        { slug: 'espresso-hub', role: 'hub', cluster: 'espresso-basics' },
        { slug: 'dial-in', role: 'spoke', cluster: 'espresso-basics' },
        { slug: 'new-spoke', role: 'spoke', cluster: 'espresso-basics' },
        { slug: 'grind-size', role: 'spoke', cluster: undefined },
        { slug: 'other-hub', role: 'hub', cluster: 'espresso-basics' },
      ],
      [{ id: 'espresso-basics', title: 'Espresso basics', pillar: 'other-hub', spokes: ['dial-in', 'new-spoke'] }],
      [cluster],
    );
    expect(drift.map((d) => d.issue).sort()).toEqual(
      ['no store cluster', 'pillar mismatch', 'spoke only in store', 'two hubs', 'unregistered', 'unregistered'].sort(),
    );
    expect(drift.find((d) => d.issue === 'no store cluster')?.slug).toBe('grind-size');
    expect(drift.find((d) => d.issue === 'two hubs')?.slug).toBe('espresso-hub, other-hub');
  });
});
