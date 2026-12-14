import {
  deriveSettingsSecretsKeySetV1,
  type AccountScopedCryptoMaterial,
} from '@happier-dev/protocol';

import type { Credentials } from '@/persistence';

function resolveSettingsSecretsMaterial(credentials: Credentials): AccountScopedCryptoMaterial | null {
  // Keyless (plain) accounts store settings secrets as server-sealed plaintext
  // values; there is no client key to derive, so secrets pass through as-is.
  if (!credentials.encryption) return null;
  return credentials.encryption.type === 'legacy'
    ? { type: 'legacy', secret: credentials.encryption.secret }
    : { type: 'dataKey', machineKey: credentials.encryption.machineKey };
}

/**
 * Returns the settings-secrets write key, or `null` for keyless (plain) accounts.
 * `sealSecretsDeep*` treats a `null` key as "leave secret values unsealed".
 */
export function deriveSettingsSecretsKeyForCredentials(credentials: Credentials): Uint8Array | null {
  const material = resolveSettingsSecretsMaterial(credentials);
  return material ? deriveSettingsSecretsKeySetV1(material).writeKey : null;
}

/** Returns the settings-secrets read keys; empty for keyless (plain) accounts. */
export function deriveSettingsSecretsReadKeysForCredentials(credentials: Credentials): readonly Uint8Array[] {
  const material = resolveSettingsSecretsMaterial(credentials);
  return material ? deriveSettingsSecretsKeySetV1(material).readKeys : [];
}
