import { category } from './category.js';
import { codeBlock, faqItem, spokeEntry, table, tableRow } from './objects.js';
import { post } from './post.js';
import { topicCluster } from './topic-cluster.js';

export { category, codeBlock, faqItem, post, spokeEntry, table, tableRow, topicCluster };

/** The document types. */
export const documentTypes = [post, category, topicCluster];

/** Object types the documents use. A Studio that already has `table`/`codeBlock` from a plugin can skip those two. */
export const objectTypes = [faqItem, spokeEntry, table, tableRow, codeBlock];

/** Every type, ready to pass to `createConfig({ schema: { types: allTypes } })`. */
export const allTypes = [...documentTypes, ...objectTypes];
