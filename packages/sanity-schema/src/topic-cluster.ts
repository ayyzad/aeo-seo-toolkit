import { defineArrayMember, defineField, defineType } from '@sanity/types';

/**
 * A topic cluster: one pillar (hub) post and the spokes that link to it. The toolkit keeps the
 * plan in `clusters.json` and mirrors it here so editors can see it in the Studio.
 */
export const topicCluster = defineType({
  name: 'topicCluster',
  title: 'Topic cluster',
  type: 'document',
  fields: [
    defineField({ name: 'title', title: 'Title', type: 'string', validation: (r) => r.required() }),
    defineField({
      name: 'slug',
      title: 'Slug',
      type: 'slug',
      options: { source: 'title', maxLength: 96 },
      validation: (r) => r.required(),
    }),
    defineField({ name: 'description', title: 'Description', type: 'text', rows: 3 }),
    defineField({
      name: 'targetKeyword',
      title: 'Target keyword',
      type: 'string',
      description: 'The query the hub post is meant to rank for.',
    }),
    defineField({
      name: 'status',
      title: 'Status',
      type: 'string',
      options: {
        list: [
          { title: 'Planning', value: 'planning' },
          { title: 'In progress', value: 'in-progress' },
          { title: 'Complete', value: 'complete' },
        ],
        layout: 'radio',
      },
      initialValue: 'planning',
    }),
    defineField({
      name: 'pillarPost',
      title: 'Pillar post',
      type: 'reference',
      to: [{ type: 'post' }],
      weak: true,
    }),
    defineField({
      name: 'spokes',
      title: 'Spokes',
      type: 'array',
      of: [defineArrayMember({ type: 'spokeEntry' })],
    }),
  ],
  preview: { select: { title: 'title', subtitle: 'targetKeyword' } },
});
