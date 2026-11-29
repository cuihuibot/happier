import { describe, expect, it } from 'vitest';

import { resolveVoiceSurfacePrimaryAction } from './voiceSurfacePrimaryAction';

const base = { readingAloud: false, canStop: true, providerId: 'local_direct', mode: 'listening', sessionId: 's1' } as const;

describe('resolveVoiceSurfacePrimaryAction', () => {
  it('sends a local recording instead of ending the voice session', () => {
    expect(resolveVoiceSurfacePrimaryAction(base)).toBe('send_recording');
    expect(resolveVoiceSurfacePrimaryAction({ ...base, providerId: 'local_conversation' })).toBe('send_recording');
  });

  it('ends the session when not recording or when the provider is not local', () => {
    expect(resolveVoiceSurfacePrimaryAction({ ...base, mode: 'thinking' })).toBe('stop');
    expect(resolveVoiceSurfacePrimaryAction({ ...base, providerId: 'realtime_elevenlabs' })).toBe('stop');
    expect(resolveVoiceSurfacePrimaryAction({ ...base, sessionId: null })).toBe('stop');
  });

  it('records the next turn while a local voice session is open between turns', () => {
    const between = { ...base, mode: 'idle', status: 'connected' } as const;
    expect(resolveVoiceSurfacePrimaryAction(between)).toBe('record');
    expect(resolveVoiceSurfacePrimaryAction({ ...between, providerId: 'local_conversation' })).toBe('record');
    expect(resolveVoiceSurfacePrimaryAction({ ...between, status: 'connecting' })).toBe('stop');
    expect(resolveVoiceSurfacePrimaryAction({ ...between, adapterId: 'realtime_elevenlabs' })).toBe('stop');
  });

  it('stops read-aloud first and starts when nothing is active', () => {
    expect(resolveVoiceSurfacePrimaryAction({ ...base, readingAloud: true })).toBe('stop_read_aloud');
    expect(resolveVoiceSurfacePrimaryAction({ ...base, canStop: false, mode: 'idle' })).toBe('start');
  });
});
