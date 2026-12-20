/**
 * Shared Google service-account auth for GSC + GA4.
 * Reads the key file at GA4_CREDENTIALS_PATH or GSC_CREDENTIALS_PATH, or, with no path set (a cloud
 * session has no key file), the JSON itself from GOOGLE_CREDENTIALS_JSON, raw or base64.
 * Errors name the variable or file, never the key: a JSON.parse message quotes a slice of its input.
 */

import { google } from 'googleapis';
import { readFileSync, existsSync } from 'node:fs';
import { optional } from '../config.js';

const SCOPES = [
  'https://www.googleapis.com/auth/webmasters.readonly',
  'https://www.googleapis.com/auth/analytics.readonly',
  // Admin API writes (event-create rules, key events) — active once the SA holds Editor on the property.
  'https://www.googleapis.com/auth/analytics.edit',
];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _auth: any = null;

export function getGoogleCredentialsPath(): string {
  const ga4Path = optional('GA4_CREDENTIALS_PATH', '');
  if (ga4Path) return ga4Path;
  return optional('GSC_CREDENTIALS_PATH', '');
}

/** True when a credentials path or GOOGLE_CREDENTIALS_JSON is set (not whether it works). */
export function hasGoogleCredentials(): boolean {
  return !!getGoogleCredentialsPath() || !!optional('GOOGLE_CREDENTIALS_JSON', '');
}

/**
 * Parse a service-account key: the JSON itself, or the same JSON base64-encoded. `source` names where it came
 * from, for the error, which never quotes the key.
 */
export function parseCredentialsJson(raw: string, source = 'GOOGLE_CREDENTIALS_JSON'): Record<string, unknown> {
  const text = raw.trim().startsWith('{') ? raw : Buffer.from(raw.trim(), 'base64').toString('utf-8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${source} is neither the service-account JSON nor that JSON in base64.`);
  }
  const key = parsed as Record<string, unknown> | null;
  if (!key || typeof key !== 'object' || typeof key.client_email !== 'string' || typeof key.private_key !== 'string') {
    throw new Error(`${source} is JSON but not a service-account key (client_email or private_key missing).`);
  }
  return key;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function loadCredentials(): any {
  const credPath = getGoogleCredentialsPath();
  if (credPath) {
    if (!existsSync(credPath)) throw new Error(`Google credentials file not found: ${credPath}`);
    return parseCredentialsJson(readFileSync(credPath, 'utf-8'), `The Google credentials file ${credPath}`);
  }
  const raw = optional('GOOGLE_CREDENTIALS_JSON', '');
  if (raw) return parseCredentialsJson(raw);
  throw new Error(
    'No Google credentials. Set GSC_CREDENTIALS_PATH (or GA4_CREDENTIALS_PATH) in .env, or GOOGLE_CREDENTIALS_JSON in the environment.',
  );
}

/** GoogleAuth client with GSC + GA4 readonly scopes. */
export function getGoogleAuth(): any {
  if (_auth) return _auth;
  _auth = new google.auth.GoogleAuth({
    credentials: loadCredentials(),
    scopes: SCOPES,
  });
  return _auth;
}

/** Service account email from the JSON key (for GA4 property access grants). */
export function getServiceAccountEmail(): string | null {
  try {
    return loadCredentials().client_email ?? null;
  } catch {
    return null;
  }
}
