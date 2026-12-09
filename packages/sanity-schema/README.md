# @aeo-seo-toolkit/sanity-schema

A small Sanity content schema that matches what aeo-seo-toolkit writes. Use it when a site's `output` is
`{ kind: 'sanity', ... }`. If your site writes Markdown files you do not need it.

## What is in it

| Type | Kind | Purpose |
| --- | --- | --- |
| `post` | document | A blog post: title, slug, excerpt, `metaTitle`, `metaDescription`, `publishedAt`, Portable Text `body`, tags, `category`, `cluster`, `role`, `faq`, `mainImage`, `relatedPosts` |
| `category` | document | A post category (title, slug, description) |
| `topicCluster` | document | A pillar post plus its spokes: title, slug, description, `targetKeyword`, `status`, `pillarPost`, `spokes` |
| `faqItem` | object | `question` and `answer` |
| `spokeEntry` | object | A spoke: a weak reference to a post and its `anchorText` |
| `table`, `tableRow` | object | A table in the body. Rows hold plain-string cells; the first row is the header |
| `codeBlock` | object | A fenced code block with `language` and `code` |

The body is Portable Text with these members: `block` (headings, lists, links, bold, italic, code), `image` (with a
required `alt` and an optional `caption`), `table`, and `codeBlock`. Those are exactly the members the toolkit's
Markdown converter produces, so what it writes is always valid.

The `cluster`, `pillarPost`, `spokes[].post` and `relatedPosts` references are weak, so a draft post can point at a
cluster that is not published yet.

## Use it in your Studio

In a Studio project, install the package (or copy `src/` into your project) and add the types to your schema:

```ts
// sanity.config.ts
import { defineConfig } from 'sanity';
import { structureTool } from 'sanity/structure';
import { allTypes } from '@aeo-seo-toolkit/sanity-schema';

export default defineConfig({
  name: 'default',
  title: 'My site',
  projectId: 'your-project-id',
  dataset: 'production',
  plugins: [structureTool()],
  schema: { types: allTypes },
});
```

Already have your own `post` type? Import only the pieces you want: `import { faqItem, spokeEntry, topicCluster } from '@aeo-seo-toolkit/sanity-schema'`,
and add the fields from `src/post.ts` to your document. The toolkit only needs the field names and shapes listed above.

If your Studio already registers `table` or `codeBlock` through a plugin (`@sanity/table`, `@sanity/code-input`),
use `[...documentTypes, faqItem, spokeEntry]` instead of `allTypes`. The plugin types need the same shapes
(`table.rows[].cells` as strings, `codeBlock.code` and `codeBlock.language`).

## Point the toolkit at the dataset

In `sites/<your-site>/site.config.ts`:

```ts
output: {
  kind: 'sanity',
  projectId: process.env.SANITY_PROJECT_ID!,
  dataset: 'production',
  apiToken: process.env.SANITY_API_TOKEN!, // an Editor token; needed to write drafts
},
```

The toolkit always writes `drafts.<id>` documents, so nothing goes live until a person publishes it in the Studio
(or you run `npm run drafts`, which lists and classifies pending drafts).

## Validate what the toolkit writes

`npm run schema-contract` (in the toolkit repo) writes sample documents, built the same way the publisher builds them,
to `output/schema-contract/documents.ndjson`. Run your Studio's `sanity documents validate` against that file to check
your schema accepts them.
