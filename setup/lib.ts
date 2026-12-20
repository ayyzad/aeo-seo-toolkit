import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const ROOT = resolve(import.meta.dirname, '..');
export const siteDir = (id: string) => resolve(ROOT, 'sites', id);
export const SITE_ID_RE = /^[a-z0-9][a-z0-9-]{1,40}$/;

export const slugifyId = (s: string) => s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

export function readJson<T = any>(path: string): T | null {
  if (!existsSync(path)) return null;
  try { return JSON.parse(readFileSync(path, 'utf8')) as T; } catch { return null; }
}

/** Run `npm run <script> -- <args>` with an args array (no shell). Returns the exit code. */
export function npmRun(script: string, args: string[] = []): number {
  const r = spawnSync('npm', ['run', script, '--', ...args], { stdio: 'inherit', cwd: ROOT });
  return r.status ?? 1;
}

/** Run a TypeScript/ESM file with tsx, without the npm script's wrapper. Returns the exit code. */
export function tsxRun(file: string, args: string[] = []): number {
  const r = spawnSync(process.execPath, ['--import', 'tsx', resolve(ROOT, file), ...args], { stdio: 'inherit', cwd: ROOT });
  return r.status ?? 1;
}

export function which(bin: string): string | null {
  const r = spawnSync('which', [bin], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** `SITE_ID` -> `SITE_ID` prefix used for per-site env var names (example-site -> EXAMPLE_SITE). */
export const envPrefix = (id: string) => id.toUpperCase().replace(/-/g, '_');
