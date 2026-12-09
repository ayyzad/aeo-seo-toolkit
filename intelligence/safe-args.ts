/**
 * Validation for values that end up in a child process's argv (site ids, page slugs).
 * Commands that shell out to other npm scripts use spawnSync with an args array, never a
 * shell string, and still validate here so a hostile slug in a data file cannot smuggle in
 * extra flags (a leading "-") or anything else unexpected.
 */

/** Default `--site` when none is given: the bundled example site. */
export const DEFAULT_SITE_ID = 'example-site';

const SAFE_ID = /^[a-z0-9][a-z0-9-]*$/i;

export function isSafeId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID.test(value);
}

export function assertSafeId(value: unknown, what = 'id'): string {
  if (!isSafeId(value)) {
    throw new Error(`Refusing unsafe ${what}: ${JSON.stringify(value)} (expected letters, digits and hyphens, not starting with a hyphen).`);
  }
  return value;
}
