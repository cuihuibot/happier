import { describe, expect, it } from 'vitest';

import type { VoiceActivityEvent } from '@/voice/activity/voiceActivityEvents';
import type { VoiceSessionSnapshot } from '@/voice/session/types';

import {
  formatDesktopVoiceShortcut,
  resolveDesktopVoiceBarModel,
  shouldShowDesktopVoiceBar,
} from './desktopVoiceBarModel';

function snapshot(overrides: Partial<VoiceSessionSnapshot> = {}): VoiceSessionSnapshot {
  return { adapterId: 'local_conversation', sessionId: 'voice-1', status: 'connected', mode: 'idle', canStop: true, ...overrides };
}

function text(kind: 'user.text' | 'assistant.text', value: string, ts: number): VoiceActivityEvent {
  return { id: `${kind}-${ts}`, ts, sessionId: 'voice-1', adapterId: 'local_conversation', kind, text: value } as VoiceActivityEvent;
}

describe('resolveDesktopVoiceBarModel', () => {
  it.each([
    [snapshot({ status: 'disconnected', mode: 'idle' }), 'paused'],
    [snapshot({ mode: 'idle' }), 'paused'],
    [snapshot({ status: 'connecting' }), 'connecting'],
    [snapshot({ mode: 'listening' }), 'listening'],
    [snapshot({ mode: 'transcribing' }), 'transcribing'],
    [snapshot({ mode: 'thinking' }), 'thinking'],
    [snapshot({ mode: 'speaking' }), 'speaking'],
  ] as const)('maps the voice session to a bar status (%#)', (snap, status) => {
    expect(resolveDesktopVoiceBarModel({ snapshot: snap, events: [], shortcutLabel: '⌥ Space' }).status).toBe(status);
  });

  it('shows what you asked while it thinks and what it says while it speaks', () => {
    const events = [text('assistant.text', 'Earlier reply', 1), text('user.text', 'Check the voice-fix session', 2)];
    const replied = [...events, text('assistant.text', 'Voice-fix is done.\nIt waits for you.', 3)];

    expect(resolveDesktopVoiceBarModel({ snapshot: snapshot({ mode: 'thinking' }), events, shortcutLabel: null }).line)
      .toBe('Check the voice-fix session');
    expect(resolveDesktopVoiceBarModel({ snapshot: snapshot({ mode: 'speaking' }), events: replied, shortcutLabel: null }).line)
      .toBe('Voice-fix is done. It waits for you.');
    for (const mode of ['idle', 'listening', 'transcribing'] as const) {
      expect(resolveDesktopVoiceBarModel({ snapshot: snapshot({ mode }), events: replied, shortcutLabel: null }).line).toBeNull();
    }
  });
});

describe('shouldShowDesktopVoiceBar', () => {
  it('shows the bar only while voice is on and Happier is not the focused window', () => {
    expect(shouldShowDesktopVoiceBar({ voiceOn: true, mainWindowFocused: false })).toBe(true);
    expect(shouldShowDesktopVoiceBar({ voiceOn: true, mainWindowFocused: true })).toBe(false);
    expect(shouldShowDesktopVoiceBar({ voiceOn: false, mainWindowFocused: false })).toBe(false);
  });
});

describe('formatDesktopVoiceShortcut', () => {
  it('uses macOS key symbols on a Mac and names elsewhere', () => {
    expect(formatDesktopVoiceShortcut('Alt+Space', 'mac')).toBe('⌥ Space');
    expect(formatDesktopVoiceShortcut('Ctrl+Alt+Space', 'mac')).toBe('⌃ ⌥ Space');
    expect(formatDesktopVoiceShortcut('Ctrl+Alt+Space', 'other')).toBe('Ctrl+Alt+Space');
    expect(formatDesktopVoiceShortcut(null, 'mac')).toBeNull();
  });
});
