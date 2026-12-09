import { createClient, type SanityClient } from '@sanity/client';
import type { SanityConfig } from '../sites/types.js';

const _cache = new Map<string, SanityClient>();

export function getSanityClient(config: SanityConfig): SanityClient {
  const key = `${config.projectId}:${config.dataset}`;
  const cached = _cache.get(key);
  if (cached) return cached;

  const client = createClient({
    projectId: config.projectId,
    dataset: config.dataset,
    apiVersion: '2025-09-25',
    token: config.apiToken,
    useCdn: false,
  });
  _cache.set(key, client);
  return client;
}
