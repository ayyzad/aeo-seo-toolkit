/**
 * Schema contract: the documents the Sanity content store writes, built exactly the way it builds
 * them, so they can be validated against the real schema before anything touches Sanity.
 *
 *   npm run schema-contract            # writes output/schema-contract/documents.ndjson
 *   (your Studio) npx sanity documents validate -y   # after importing the ndjson into a scratch dataset
 *
 * The vitest suite in shared/lib/__tests__/schema-contract.test.ts checks the same documents
 * structurally (field names, body members, mark shapes) so the cheap check runs on every test run.
 *
 * Three documents: a fully populated post (cover, category, cluster, related posts), a
 * topicCluster, and a lean post (role + weak cluster, no cover and no category).
 *
 * The sample content is for the fictional brand Brewline, and the category ids are generic
 * placeholders; nothing here reads a site config.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { nanoid } from 'nanoid';
import { markdownToPortableText } from './lib/markdown-to-portable-text.js';
import { buildPostDocument } from './lib/post-document.js';

/** Placeholder category document ids, one per generic category. */
export const CATEGORIES: Record<string, string> = {
  guides: 'category-guides',
  comparisons: 'category-comparisons',
  news: 'category-news',
};

export const SAMPLE_POST_MARKDOWN = `## Why pressure matters for espresso

Most home machines quote a pump pressure of **15 bar**, but the number that matters is the *brew* pressure at the puck, which sits near 9 bar.

- Grind fine enough to hold 9 bar
- Tamp level and firm
- Aim for a 25 to 30 second shot

Read [how to dial in a shot](https://brewline.example/blog/dial-in-espresso) before you start.

| Machine | Brew pressure | Warm-up |
| --- | --- | --- |
| Brewline One | 9 bar | 25 s |
| Typical pump machine | 9 to 15 bar | 3 min |

![A chart of pressure over a 30 second shot](image-0123456789abcdef0123456789abcdef01234567-1200x630-png)

## What happens next

A short closing paragraph with \`inline code\` and ~~a correction~~.

\`\`\`bash
npx brewline-cli --profile classic
\`\`\`
`;

export const SAMPLE_ROLE_MARKDOWN = `## What changed

The Brewline One now pre-infuses for three seconds before the pump reaches full pressure.

- Update the firmware from the app
- Pre-infusion is on by default

Nothing changes for shots you have already saved.
`;

/** A stable id keeps the ndjson diffable between runs. */
const STABLE_KEY = () => 'k' + nanoid(8);

export const PLACEHOLDER_IMAGE_ASSET = 'image-0123456789abcdef0123456789abcdef01234567-1200x630-png';

export interface ContractOptions {
  /**
   * A published `sanity.imageAsset` _id. The structural test uses the
   * placeholder; the CLI resolves a real one so the Studio's reference check
   * ("Referenced document must be published") exercises the real thing.
   */
  imageAssetId?: string;
}

export function contractDocuments(options: ContractOptions = {}): Record<string, unknown>[] {
  const imageAssetId = options.imageAssetId ?? PLACEHOLDER_IMAGE_ASSET;
  const body = markdownToPortableText(SAMPLE_POST_MARKDOWN.replace(PLACEHOLDER_IMAGE_ASSET, imageAssetId), [
    {
      assetId: imageAssetId,
      alt: 'Inline chart',
      afterHeading: 'What happens next',
      caption: 'Pump rating versus brew pressure',
    },
  ]);

  const post = buildPostDocument({
    id: 'drafts.schema-contract-post',
    title: 'Schema contract: a post the way the content store writes it',
    slug: 'schema-contract-post',
    body,
    excerpt: 'Every field the content store can set, in the shape it sets it.',
    metaTitle: 'Espresso pressure explained | Brewline',
    metaDescription: 'What brew pressure means for a home espresso shot, and how to hit 9 bar.',
    publishedAt: '2026-09-04T00:00:00.000Z',
    tags: ['espresso', 'pressure', 'guide'],
    categoryId: CATEGORIES['guides'],
    faq: [
      { question: 'Is 15 bar better than 9 bar?', answer: 'No. 9 bar at the puck is the target.' },
      { question: 'How long should a shot take?', answer: 'Twenty-five to thirty seconds.' },
    ],
    coverImage: { assetId: imageAssetId, alt: 'Cover' },
  }) as unknown as Record<string, unknown>;

  // Fields set after creation (cluster sync).
  post.cluster = { _type: 'reference', _ref: 'cluster-schema-contract', _weak: true };
  post.role = 'spoke';
  post.relatedPosts = [
    { _type: 'reference', _ref: 'schema-contract-sibling', _key: STABLE_KEY(), _weak: true },
  ];

  const cluster = {
    _id: 'drafts.cluster-schema-contract',
    _type: 'topicCluster',
    title: 'Schema contract cluster',
    slug: { _type: 'slug', current: 'schema-contract' },
    description: 'A cluster the way the content store creates it.',
    targetKeyword: 'espresso pressure',
    status: 'in-progress',
    pillarPost: { _type: 'reference', _ref: 'schema-contract-post', _weak: true },
    spokes: [
      {
        _type: 'spokeEntry',
        _key: STABLE_KEY(),
        post: { _type: 'reference', _ref: 'schema-contract-sibling', _weak: true },
        anchorText: 'schema contract',
      },
    ],
  };

  // A lean post: role + weak cluster ref set at build time, no category and no cover
  // (those get set by hand in Studio after review), no inline images.
  const rolePost = buildPostDocument({
    id: 'drafts.schema-contract-role-post',
    title: 'Schema contract: a lean post with a role and a cluster',
    slug: 'schema-contract-role-post',
    body: markdownToPortableText(SAMPLE_ROLE_MARKDOWN),
    excerpt: 'The smallest post that still carries a role and a cluster.',
    publishedAt: '2026-09-04T00:00:00.000Z',
    role: 'spoke',
    clusterId: 'cluster-schema-contract',
    faq: [{ question: 'Is pre-infusion on by default?', answer: 'Yes, for three seconds.' }],
  }) as unknown as Record<string, unknown>;

  return [post, cluster, rolePost];
}

export function writeContractNdjson(
  options: ContractOptions = {},
  outDir = resolve(process.cwd(), 'output/schema-contract'),
): string {
  mkdirSync(outDir, { recursive: true });
  const file = resolve(outDir, 'documents.ndjson');
  writeFileSync(file, contractDocuments(options).map((d) => JSON.stringify(d)).join('\n') + '\n');
  return file;
}

/**
 * First image asset in a dataset, so the Studio's reference check ("Referenced document must be
 * published") exercises a real asset. Needs SANITY_PROJECT_ID; SANITY_DATASET defaults to
 * `production`; set SANITY_API_TOKEN for a private dataset.
 */
async function resolvePublishedImageAsset(): Promise<string> {
  const projectId = process.env.SANITY_PROJECT_ID;
  if (!projectId) throw new Error('Set SANITY_PROJECT_ID (and optionally SANITY_DATASET, SANITY_API_TOKEN) to resolve a real image asset.');
  const dataset = process.env.SANITY_DATASET || 'production';
  const query = encodeURIComponent('*[_type == "sanity.imageAsset"] | order(_createdAt asc) [0]._id');
  const token = process.env.SANITY_API_TOKEN;
  const res = await fetch(`https://${projectId}.api.sanity.io/v2025-01-01/data/query/${dataset}?query=${query}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) throw new Error(`Could not query ${projectId}/${dataset}: HTTP ${res.status}`);
  const { result } = (await res.json()) as { result: string | null };
  if (!result) throw new Error(`No image asset in ${projectId}/${dataset}`);
  return result;
}

if (process.argv[1] && process.argv[1].endsWith('schema-contract.ts')) {
  const imageAssetId = await resolvePublishedImageAsset();
  const file = writeContractNdjson({ imageAssetId });
  console.log(`Wrote ${file} (image asset ${imageAssetId})`);
}
