/**
 * Convert Sanity Portable Text blocks to markdown.
 * Handles the block types produced by our markdownToPortableText() converter.
 */

interface PtSpan {
  _type: 'span';
  text: string;
  marks?: string[];
}

interface PtBlock {
  _type: 'block';
  _key?: string;
  style?: string;
  children?: PtSpan[];
  listItem?: 'bullet' | 'number';
  level?: number;
  markDefs?: Array<{ _key: string; _type: string; href?: string }>;
}

interface PtImage {
  _type: 'image';
  _key?: string;
  asset?: { _ref: string };
  alt?: string;
  caption?: string;
}

interface PtTableRow {
  _type: 'tableRow';
  _key?: string;
  cells?: string[];
}

interface PtTable {
  _type: 'table';
  _key?: string;
  rows?: PtTableRow[];
}

type PtNode = PtBlock | PtImage | PtTable | { _type: string; [key: string]: unknown };

function spanToMarkdown(span: PtSpan, markDefs: Map<string, { _key: string; _type: string; href?: string }>): string {
  let text = span.text;
  if (!span.marks || span.marks.length === 0) return text;

  for (const mark of span.marks) {
    if (mark === 'strong') {
      text = `**${text}**`;
    } else if (mark === 'em') {
      text = `*${text}*`;
    } else if (mark === 'code') {
      text = `\`${text}\``;
    } else if (mark === 'strike-through') {
      text = `~~${text}~~`;
    } else if (mark === 'underline') {
      text = `<u>${text}</u>`;
    } else {
      const def = markDefs.get(mark);
      if (def?._type === 'link' && def.href) {
        text = `[${text}](${def.href})`;
      }
    }
  }
  return text;
}

function blockToMarkdown(block: PtBlock): string {
  const markDefs = new Map(
    (block.markDefs || []).map((d) => [d._key, d]),
  );

  const text = (block.children || [])
    .map((child) => spanToMarkdown(child, markDefs))
    .join('');

  const style = block.style || 'normal';

  if (style.startsWith('h')) {
    const level = parseInt(style.slice(1), 10);
    return `${'#'.repeat(level)} ${text}`;
  }

  if (style === 'blockquote') {
    return `> ${text}`;
  }

  if (block.listItem === 'bullet') {
    const indent = '  '.repeat((block.level || 1) - 1);
    return `${indent}- ${text}`;
  }

  if (block.listItem === 'number') {
    const indent = '  '.repeat((block.level || 1) - 1);
    return `${indent}1. ${text}`;
  }

  return text;
}

function tableToMarkdown(table: PtTable): string {
  const rows = table.rows || [];
  if (rows.length === 0) return '';

  const lines: string[] = [];
  rows.forEach((row, i) => {
    const cells = (row.cells || []).map((c) => c.replace(/\|/g, '\\|'));
    lines.push(`| ${cells.join(' | ')} |`);
    // Insert separator after the first row (header)
    if (i === 0) {
      lines.push(`| ${cells.map(() => '---').join(' | ')} |`);
    }
  });
  return lines.join('\n');
}

export function portableTextToMarkdown(blocks: PtNode[]): string {
  const lines: string[] = [];
  let prevWasList = false;

  for (const node of blocks) {
    if (node._type === 'codeBlock') {
      const code = node as { code?: string; language?: string };
      lines.push('```' + (code.language || ''));
      lines.push(code.code || '');
      lines.push('```');
      lines.push('');
      prevWasList = false;
      continue;
    }

    if (node._type === 'image') {
      const img = node as PtImage;
      const alt = img.alt || '';
      lines.push(`![${alt}](${img.asset?._ref || ''})`);
      if (img.caption) lines.push(`*${img.caption}*`);
      lines.push('');
      prevWasList = false;
      continue;
    }

    if (node._type === 'table') {
      const table = node as PtTable;
      const md = tableToMarkdown(table);
      if (md) {
        if (lines.length > 0) lines.push('');
        lines.push(md);
        lines.push('');
      }
      prevWasList = false;
      continue;
    }

    if (node._type === 'block') {
      const block = node as PtBlock;
      const md = blockToMarkdown(block);

      if (block.style?.startsWith('h') && lines.length > 0) {
        lines.push('');
      }

      if (prevWasList && !block.listItem) {
        lines.push('');
      }

      lines.push(md);

      if (!block.listItem) {
        lines.push('');
      }

      prevWasList = !!block.listItem;
      continue;
    }
  }

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
