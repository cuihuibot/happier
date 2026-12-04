import type { VoiceSettings } from '@/sync/domains/settings/voiceSettings';

/**
 * Hosted (Happier) voice is turned off on servers that do not offer it. Until the account settings have
 * loaded, a fresh profile only holds factory defaults, which use hosted voice; turning those off would save
 * the whole default voice block over the account's real voice setup.
 */
export function shouldTurnOffHostedVoice(params: Readonly<{
  isAuthenticated: boolean;
  happierVoiceSupported: boolean | null | undefined;
  settingsVersion: number | null;
  voice: VoiceSettings;
}>): boolean {
  if (!params.isAuthenticated || params.happierVoiceSupported !== false) return false;
  if (params.settingsVersion == null) return false;
  return params.voice.providerId === 'realtime_elevenlabs'
    && params.voice.adapters.realtime_elevenlabs.billingMode === 'happier';
}
