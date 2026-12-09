import { defineArrayMember, defineField, defineType } from '@sanity/types';

/**
 * Plain object types for the body of a post. The Studio plugins (`@sanity/table`,
 * `@sanity/code-input`) define similarly named types only inside a running Studio,
 * so these stand-ins let the toolkit compile the schema outside one and validate
 * what it writes. In your own Studio you can keep these as they are.
 */

/** One row of a table: a list of plain-string cells. */
export const tableRow = defineType({
  name: 'tableRow',
  title: 'Table row',
  type: 'object',
  fields: [
    defineField({
      name: 'cells',
      title: 'Cells',
      type: 'array',
      of: [defineArrayMember({ type: 'string' })],
    }),
  ],
});

/** A table. The first row is the header row. */
export const table = defineType({
  name: 'table',
  title: 'Table',
  type: 'object',
  fields: [
    defineField({
      name: 'rows',
      title: 'Rows',
      type: 'array',
      of: [defineArrayMember({ type: 'tableRow' })],
    }),
  ],
});

/** A fenced code block. */
export const codeBlock = defineType({
  name: 'codeBlock',
  title: 'Code block',
  type: 'object',
  fields: [
    defineField({ name: 'language', title: 'Language', type: 'string' }),
    defineField({ name: 'code', title: 'Code', type: 'text', rows: 8 }),
  ],
});

/** One question and answer pair, rendered as an FAQ section and as FAQPage structured data. */
export const faqItem = defineType({
  name: 'faqItem',
  title: 'FAQ item',
  type: 'object',
  fields: [
    defineField({ name: 'question', title: 'Question', type: 'string', validation: (r) => r.required() }),
    defineField({ name: 'answer', title: 'Answer', type: 'text', rows: 4, validation: (r) => r.required() }),
  ],
  preview: { select: { title: 'question', subtitle: 'answer' } },
});

/** A spoke in a topic cluster: the post and the anchor text the hub uses to link to it. */
export const spokeEntry = defineType({
  name: 'spokeEntry',
  title: 'Spoke',
  type: 'object',
  fields: [
    defineField({
      name: 'post',
      title: 'Post',
      type: 'reference',
      to: [{ type: 'post' }],
      weak: true,
    }),
    defineField({ name: 'anchorText', title: 'Anchor text', type: 'string' }),
  ],
  preview: { select: { title: 'anchorText', subtitle: 'post.title' } },
});
