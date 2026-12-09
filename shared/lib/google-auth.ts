/**
 * Shared Google service-account auth for GSC + GA4.
 * Reuses GSC_CREDENTIALS_PATH (or GA4_CREDENTIALS_PATH if set).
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

/** GoogleAuth client with GSC + GA4 readonly scopes. */
export function getGoogleAuth(): any {
  if (_auth) return _auth;
  const credPath = getGoogleCredentialsPath();
  if (!credPath) {
    throw new Error(
      'No Google credentials path. Set GSC_CREDENTIALS_PATH (or GA4_CREDENTIALS_PATH) in .env',
    );
  }
  if (!existsSync(credPath)) {
    throw new Error(`Google credentials file not found: ${credPath}`);
  }
  const creds = JSON.parse(readFileSync(credPath, 'utf-8'));
  _auth = new google.auth.GoogleAuth({
    credentials: creds,
    scopes: SCOPES,
  });
  return _auth;
}

/** Service account email from the JSON key (for GA4 property access grants). */
export function getServiceAccountEmail(): string | null {
  try {
    const credPath = getGoogleCredentialsPath();
    if (!credPath || !existsSync(credPath)) return null;
    const creds = JSON.parse(readFileSync(credPath, 'utf-8'));
    return creds.client_email ?? null;
  } catch {
    return null;
  }
}
