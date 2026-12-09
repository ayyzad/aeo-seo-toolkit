// ── Formatting helper ──

function formatLabel(key: string): string {
  return key
    .replace(/([A-Z])/g, ' $1')
    .replace(/^./, (s) => s.toUpperCase())
    .trim();
}

function formatValue(key: string, val: unknown): string {
  if (typeof val === 'string') {
    return `## ${formatLabel(key)}\n${val}`;
  }
  if (Array.isArray(val)) {
    const items = val.map((item) =>
      typeof item === 'string'
        ? `- ${item}`
        : `- **${(item as any).name}** — ${(item as any).description ?? (item as any).angle}`,
    );
    return `## ${formatLabel(key)}\n${items.join('\n')}`;
  }
  if (typeof val === 'object' && val !== null) {
    const sub = Object.entries(val as Record<string, unknown>)
      .map(([k, v]) => {
        if (typeof v === 'string') return `**${formatLabel(k)}:** ${v}`;
        if (Array.isArray(v)) {
          const items = v.map((item, i) =>
            typeof item === 'string' ? `${i + 1}. ${item}` : `- **${item.name}** — ${item.description ?? item.angle}`,
          );
          return `### ${formatLabel(k)}\n${items.join('\n')}`;
        }
        return '';
      })
      .filter(Boolean)
      .join('\n\n');
    return `## ${formatLabel(key)}\n${sub}`;
  }
  return '';
}

// ── Public API ──

/**
 * Format selected sections from a brand kit object for injection into prompts.
 */
export function formatBrandKitSection(data: Record<string, any>, ...sections: string[]): string {
  return sections.map((key) => formatValue(key, data[key])).join('\n\n');
}

/**
 * Format selected sections from a knowledge base object for injection into prompts.
 */
export function formatKnowledgeSection(data: Record<string, any>, ...sections: string[]): string {
  return sections.map((key) => formatValue(key, data[key])).join('\n\n');
}
