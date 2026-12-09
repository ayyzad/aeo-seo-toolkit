import type { OntGraph, OntLink, OntObject, ObjectType, LinkType } from './types.js';
import type { OntId } from './ids.js';

/** Mutable builder for derived ontology graphs. */
export class GraphBuilder {
  private objects = new Map<OntId, OntObject>();
  private links: OntLink[] = [];
  private linkKeys = new Set<string>();

  constructor(
    readonly siteId: string,
    readonly windowId: string | null = null,
  ) {}

  upsert(obj: OntObject): void {
    const existing = this.objects.get(obj.id);
    if (existing) {
      this.objects.set(obj.id, {
        ...existing,
        label: obj.label ?? existing.label,
        props: { ...existing.props, ...obj.props },
      });
    } else {
      this.objects.set(obj.id, obj);
    }
  }

  ensure(
    id: OntId,
    type: ObjectType,
    label?: string,
    props: Record<string, unknown> = {},
  ): OntObject {
    this.upsert({ id, type, label, props });
    return this.objects.get(id)!;
  }

  link(type: LinkType, from: OntId, to: OntId, props?: Record<string, unknown>): void {
    const key = `${type}|${from}|${to}`;
    if (this.linkKeys.has(key)) return;
    this.linkKeys.add(key);
    this.links.push({ type, from, to, props });
  }

  has(id: OntId): boolean {
    return this.objects.has(id);
  }

  get(id: OntId): OntObject | undefined {
    return this.objects.get(id);
  }

  objectsOfType(type: ObjectType): OntObject[] {
    return [...this.objects.values()].filter((o) => o.type === type);
  }

  linksOfType(type: LinkType): OntLink[] {
    return this.links.filter((l) => l.type === type);
  }

  neighbors(id: OntId, type?: LinkType): OntLink[] {
    return this.links.filter(
      (l) => (l.from === id || l.to === id) && (!type || l.type === type),
    );
  }

  build(): OntGraph {
    const byType: Record<string, number> = {};
    for (const o of this.objects.values()) {
      byType[o.type] = (byType[o.type] ?? 0) + 1;
    }
    return {
      schemaVersion: 1,
      siteId: this.siteId,
      builtAt: new Date().toISOString(),
      windowId: this.windowId,
      objects: [...this.objects.values()],
      links: [...this.links],
    };
  }

  stats(): Record<string, number> {
    const byType: Record<string, number> = {};
    for (const o of this.objects.values()) {
      byType[o.type] = (byType[o.type] ?? 0) + 1;
    }
    return byType;
  }
}
