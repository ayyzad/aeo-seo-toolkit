import type { OntGraph } from './types.js';

export interface InvariantResult {
  errors: string[];
  warnings: string[];
}

/**
 * Hard gates on derived graph. Fail closed on identity/link integrity.
 */
export function checkInvariants(graph: OntGraph): InvariantResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const ids = new Set(graph.objects.map((o) => o.id));

  // Unique ids (map already enforces; double-check)
  if (ids.size !== graph.objects.length) {
    errors.push('Duplicate object ids in graph');
  }

  // Link endpoints must exist
  for (const l of graph.links) {
    if (!ids.has(l.from)) errors.push(`Link ${l.type} missing from: ${l.from}`);
    if (!ids.has(l.to)) errors.push(`Link ${l.type} missing to: ${l.to}`);
  }

  // Observation metrics must not merge gsc+ga4
  for (const o of graph.objects.filter((x) => x.type === 'Observation')) {
    const m = o.props.metrics as Record<string, unknown> | undefined;
    if (m && 'impressions' in m && 'sessions' in m) {
      errors.push(`Observation ${o.id} merges impressions and sessions`);
    }
  }

  // Theme codes must be theme:* objects that exist (already endpoint check)
  const themes = new Set(
    graph.objects.filter((o) => o.type === 'Theme').map((o) => o.id),
  );
  for (const l of graph.links.filter((x) => x.type === 'expressesTheme')) {
    if (!themes.has(l.to)) {
      errors.push(`expressesTheme to non-theme ${l.to}`);
    }
  }

  // Own brand role consistency
  for (const o of graph.objects.filter((x) => x.type === 'Brand')) {
    if (o.props.role !== 'own' && o.props.role !== 'competitor') {
      warnings.push(`Brand ${o.id} missing role`);
    }
  }

  // Opportunities (if any) should have supports — checked after synthesize; skip here

  if (graph.objects.length === 0) {
    warnings.push('Empty graph — no maps or seeds loaded');
  }

  return { errors, warnings };
}
