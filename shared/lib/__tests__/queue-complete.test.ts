import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sameEntry, type QueueEntry } from '../queue.js';

describe('sameEntry', () => {
  const a: QueueEntry = { contentType: 'alternatives', clusterRole: 'spoke', keywords: 'apps like fetch', questions: 'q' };
  it('matches on inputs, not object identity', () => {
    expect(sameEntry(a, { ...a })).toBe(true);
    expect(sameEntry(a, { ...a, keywords: 'other' })).toBe(false);
    expect(sameEntry(a, { ...a, aeoIntel: { x: 1 } })).toBe(true); // intel payload is not identity
  });
});
