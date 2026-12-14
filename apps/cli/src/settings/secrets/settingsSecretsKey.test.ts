import { describe, expect, it } from 'vitest';

import { sealSecretsDeepV1, unsealSecretsDeepWithKeysV1 } from '@happier-dev/protocol';

import {
  deriveSettingsSecretsKeyForCredentials,
  deriveSettingsSecretsReadKeysForCredentials,
} from './settingsSecretsKey';

describe('settingsSecretsKey', () => {
  it('derives no key material for keyless (plain) credentials instead of throwing', () => {
    const credentials = { token: 'plain-token', encryption: null };
    expect(deriveSettingsSecretsKeyForCredentials(credentials)).toBeNull();
    expect(deriveSettingsSecretsReadKeysForCredentials(credentials)).toEqual([]);
  });

  it('leaves plain-account secret values readable and unsealed', () => {
    const credentials = { token: 'plain-token', encryption: null };
    const settings = { apiKey: { _isSecretValue: true as const, value: 'server-sealed-at-rest' } };
    const sealed = sealSecretsDeepV1(settings, deriveSettingsSecretsKeyForCredentials(credentials), () => new Uint8Array(24));
    expect(sealed).toEqual(settings);
    expect(unsealSecretsDeepWithKeysV1(sealed, deriveSettingsSecretsReadKeysForCredentials(credentials))).toEqual(settings);
  });

  it('still derives keys for keyed credentials', () => {
    const credentials = { token: 't', encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) } };
    expect(deriveSettingsSecretsKeyForCredentials(credentials)).toBeInstanceOf(Uint8Array);
    expect(deriveSettingsSecretsReadKeysForCredentials(credentials).length).toBeGreaterThan(0);
  });
});
