import { htmlToBlocks } from '@portabletext/block-tools';
import { allTypes } from '@aeo-seo-toolkit/sanity-schema';
import { Schema } from '@sanity/schema';
import { builtinTypes } from '@sanity/schema/_internal';
import type { ArraySchemaType } from '@sanity/types';
import { JSDOM } from 'jsdom';
import { marked } from 'marked';
import { nanoid } from 'nanoid';

/**
 * The real content schema, compiled once. `allTypes` is the three documents
 * plus plain `table`/`tableRow`/`codeBlock` stand-ins (the Studio plugins only
 * define those inside a Studio); `builtinTypes` are the asset/geopoint types
 * a Studio registers implicitly (sanity.imageAsset, sanity.imageHotspot, …).
 * Nothing here is hand-modelled any more: what the Studio accepts is exactly
 * what this converter is allowed to emit.
 */
const schema = Schema.compile({ name: 'aeo-seo-toolkit', types: [...builtinTypes, ...allTypes] });

/** Documents with a Portable Text `body` the engine writes. */
export type BodyDocumentType = 'post';

function bodyTypeOf(documentType: BodyDocumentType): ArraySchemaType {
  const doc = schema.get(documentType);
  const body = doc?.fields?.find((f: { name: string }) => f.name === 'body');
  if (!body || body.type.jsonType !== 'array') {
    throw new Error(
      `@aeo-seo-toolkit/sanity-schema: ${documentType}.body is not an array type — the schema package and the engine disagree`,
    );
  }
  return body.type as ArraySchemaType;
}

const BODY_TYPES: Record<BodyDocumentType, ArraySchemaType> = {
  post: bodyTypeOf('post'),
};

/** Member type names a body accepts (`block`, `table`, `image`, `video`, …). */
export function bodyMemberNames(documentType: BodyDocumentType = 'post'): string[] {
  return (BODY_TYPES[documentType].of ?? []).map((m) => m.name);
}

/** Field names of a document type, for "unknown field" checks before writing. */
export function documentFieldNames(documentType: string): string[] {
  const doc = schema.get(documentType);
  if (!doc?.fields) throw new Error(`@aeo-seo-toolkit/sanity-schema: unknown document type "${documentType}"`);
  return doc.fields.map((f: { name: string }) => f.name);
}

interface InlineImageRef {
  assetId: string;
  alt: string;
  afterHeading: string;
  caption?: string;
}

export interface MarkdownToPortableTextOptions {
  /** Which document's `body` the output is for. Defaults to `post`. */
  documentType?: BodyDocumentType;
}

// Markdown tables → the `table` object (rows[].cells[] strings).
const TABLE_RULE = {
  deserialize(el: any, _next: any, _block: any) {
    if (el.tagName?.toLowerCase() !== 'table') return undefined;
    const rows: { cells: string[] }[] = [];
    const trs = el.querySelectorAll('tr');
    for (const tr of trs) {
      const cells: string[] = [];
      const tds = tr.querySelectorAll('td, th');
      for (const td of tds) {
        cells.push(td.textContent?.trim() || '');
      }
      rows.push({ cells });
    }
    return {
      _type: 'table',
      _key: nanoid(12),
      rows: rows.map((row) => ({
        _type: 'tableRow',
        _key: nanoid(12),
        cells: row.cells,
      })),
    };
  },
};

// Markdown images → an image block, but only for a Sanity asset id. An
// external or local src used to produce an asset-less block that fails
// validation; it is dropped so the paragraph text survives.
const IMAGE_RULE = {
  deserialize(el: any, _next: any, _block: any) {
    if (el.tagName?.toLowerCase() !== 'img') return undefined;
    const src = el.getAttribute('src') || '';
    const alt = el.getAttribute('alt') || '';
    if (!src.startsWith('image-')) return undefined;
    return {
      _type: 'image',
      _key: nanoid(12),
      asset: { _type: 'reference', _ref: src },
      alt,
    };
  },
};

// Fenced code (marked emits <pre><code class="language-x">) → the shared
// `codeBlock` object. Only when the target body accepts it; a body without
// that member keeps block-tools' default, a plain paragraph.
const CODE_RULE = {
  deserialize(el: any, _next: any, _block: any) {
    if (el.tagName?.toLowerCase() !== 'pre') return undefined;
    const codeEl = el.querySelector('code') ?? el;
    const cls: string = codeEl.getAttribute?.('class') || '';
    const language = cls.match(/(?:^|\s)language-([\w+-]+)/)?.[1];
    const code = (codeEl.textContent || '').replace(/\n$/, '');
    if (!code) return undefined;
    return {
      _type: 'codeBlock',
      _key: nanoid(12),
      code,
      ...(language ? { language } : {}),
    };
  },
};

export function markdownToPortableText(
  markdown: string,
  inlineImages?: InlineImageRef[],
  options: MarkdownToPortableTextOptions = {},
): any[] {
  const documentType = options.documentType ?? 'post';
  const bodyType = BODY_TYPES[documentType];
  const allowed = new Set(bodyMemberNames(documentType));

  if (inlineImages && inlineImages.length > 0 && !allowed.has('image')) {
    throw new Error(`${documentType}.body does not accept image blocks; inline images cannot be inserted`);
  }

  // Convert markdown to HTML
  const html = marked.parse(markdown, { async: false }) as string;

  // Parse HTML and convert to portable text
  const dom = new JSDOM(`<!DOCTYPE html><body>${html}</body>`);
  const doc = dom.window.document;

  // Custom rules only for members this body accepts; anything else falls
  // through to block-tools, which keeps the text as plain blocks.
  const blocks = htmlToBlocks(doc.body.innerHTML, bodyType, {
    parseHtml: (htmlStr: string) => new JSDOM(htmlStr).window.document,
    rules: [
      ...(allowed.has('table') ? [TABLE_RULE] : []),
      ...(allowed.has('image') ? [IMAGE_RULE] : []),
      ...(allowed.has('codeBlock') ? [CODE_RULE] : []),
    ],
  });

  // Add _key to all blocks that don't have one
  const result = (blocks as any[]).map((block: any) => ({
    ...block,
    _key: block._key || nanoid(12),
  }));

  // Insert inline images at correct positions (after matching headings)
  if (inlineImages && inlineImages.length > 0) {
    const finalBlocks: any[] = [];
    for (const block of result) {
      finalBlocks.push(block);
      // Check if this block is a heading that matches an inline image
      if (block._type === 'block' && block.style?.startsWith('h')) {
        const blockText = (block.children || [])
          .map((c: any) => c.text || '')
          .join('')
          .toLowerCase();
        for (const img of inlineImages) {
          if (blockText.includes(img.afterHeading.toLowerCase().slice(0, 20))) {
            finalBlocks.push({
              _type: 'image',
              _key: nanoid(12),
              asset: { _type: 'reference', _ref: img.assetId },
              alt: img.alt,
              ...(img.caption ? { caption: img.caption } : {}),
            });
          }
        }
      }
    }
    return finalBlocks;
  }

  return result;
}
