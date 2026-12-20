import { afterEach, describe, expect, it, vi } from 'vitest';

const KEY = { type: 'service_account', client_email: 'reader@example.iam.gserviceaccount.com', private_key: 'not-a-real-key' };

// Stand-in for the env so a developer's own .env (with a real key path) never leaks in.
let env: Record<string, string> = {};
vi.mock('../../config.js', () => ({ optional: (key: string, fallback: string) => env[key] || fallback }));

afterEach(() => {
  env = {};
});

describe('Google credentials from the environment', () => {
  it('reads GOOGLE_CREDENTIALS_JSON raw or base64 when no path is set', async () => {
    const { parseCredentialsJson, hasGoogleCredentials, getServiceAccountEmail } = await import('../google-auth.js');
    expect(parseCredentialsJson(JSON.stringify(KEY))).toEqual(KEY);
    expect(parseCredentialsJson(Buffer.from(JSON.stringify(KEY)).toString('base64'))).toEqual(KEY);
    expect(() => parseCredentialsJson('not json')).toThrow(/GOOGLE_CREDENTIALS_JSON/);
    expect(() => parseCredentialsJson('{"client_email": 1')).not.toThrow(/client_email/); // never quotes the input
    expect(() => parseCredentialsJson('{"type": "user"}')).toThrow(/not a service-account key/);

    env = { GOOGLE_CREDENTIALS_JSON: Buffer.from(JSON.stringify(KEY)).toString('base64') };
    expect(hasGoogleCredentials()).toBe(true);
    expect(getServiceAccountEmail()).toBe(KEY.client_email);
  });

  it('prefers a credentials path, and reports none when nothing is set', async () => {
    const { hasGoogleCredentials, getServiceAccountEmail, getGoogleCredentialsPath } = await import('../google-auth.js');
    expect(hasGoogleCredentials()).toBe(false);
    expect(getServiceAccountEmail()).toBeNull();

    env = { GSC_CREDENTIALS_PATH: '/nowhere/key.json', GOOGLE_CREDENTIALS_JSON: JSON.stringify(KEY) };
    expect(getGoogleCredentialsPath()).toBe('/nowhere/key.json');
    expect(getServiceAccountEmail()).toBeNull(); // the path wins, and that file does not exist
  });
});
