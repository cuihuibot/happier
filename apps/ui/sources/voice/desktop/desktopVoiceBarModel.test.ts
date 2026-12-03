import { describe, expect, it } from 'vitest';

import type { VoiceActivityEvent } from '@/voice/activity/voiceActivityEvents';
import type { VoiceSessionSnapshot } from '@/voice/session/types';

import {
  DESKTOP_VOICE_BAR_WINDOW,
  formatDesktopVoiceShortcut,
  resolveDesktopVoiceBarModel,
  resolveDesktopVoiceBarWindow,
  shouldShowDesktopVoiceBar,
} from './desktopVoiceBarModel';

function snapshot(overrides: Partial<VoiceSessionSnapshot> = {}): VoiceSessionSnapshot {
  return { adapterId: 'local_conversation', sessionId: 'voice-1', status: 'connected', mode: 'idle', canStop: true, ...overrides };
}

function text(kind: 'user.text' | 'assistant.text', value: string, ts: number): VoiceActivityEvent {
  return { id: `${kind}-${ts}`, ts, sessionId: 'voice-1', adapterId: 'local_conversation', kind, text: value } as VoiceActivityEvent;
}

function model(overrides: Partial<Parameters<typeof resolveDesktopVoiceBarModel>[0]> = {}) {
  return resolveDesktopVoiceBarModel({
    snapshot: snapshot(),
    providerId: 'local_conversation',
    events: [],
    shortcutLabel: '⌥ Space',
    chatAvailable: true,
    chat: { open: false, sending: false, result: null },
    attention: null,
    panelSide: 'above',
    ...overrides,
  });
}

describe('resolveDesktopVoiceBarModel', () => {
  it.each([
    [snapshot({ status: 'disconnected', mode: 'idle', canStop: false }), 'paused', 'default', false, 'start'],
    [snapshot({ mode: 'idle' }), 'active', 'connected', false, 'record'],
    [snapshot({ status: 'connecting' }), 'connecting', 'connecting', true, 'stop'],
    [snapshot({ mode: 'listening' }), 'listening', 'connected', false, 'send_recording'],
    [snapshot({ mode: 'transcribing' }), 'transcribing', 'connecting', true, 'stop'],
    [snapshot({ mode: 'thinking' }), 'thinking', 'connecting', true, 'stop'],
    [snapshot({ mode: 'speaking' }), 'speaking', 'connected', false, 'stop'],
    [snapshot({ status: 'error' }), 'error', 'error', false, 'stop'],
  ] as const)('matches the voice panel status, dot and primary button (%#)', (snap, status, tone, pulsing, primaryAction) => {
    expect(model({ snapshot: snap })).toMatchObject({ status, tone, pulsing, primaryAction });
  });

  it('offers the same secondary controls as the voice panel', () => {
    expect(model({ snapshot: snapshot({ mode: 'listening' }) })).toMatchObject({ listening: true, canDiscard: true, canEndVoice: false, canCancelTurn: false });
    expect(model({ snapshot: snapshot({ mode: 'idle' }) })).toMatchObject({ listening: false, canDiscard: false, canEndVoice: true, canCancelTurn: false });
    expect(model({ snapshot: snapshot({ mode: 'speaking' }) })).toMatchObject({ speaking: true, canCancelTurn: true });
    expect(model({ snapshot: snapshot({ mode: 'thinking' }) })).toMatchObject({ speaking: false, canCancelTurn: true });
  });

  it('shows what you asked while it thinks and what it says while it speaks', () => {
    const events = [text('assistant.text', 'Earlier reply', 1), text('user.text', 'Check the voice-fix session', 2)];
    const replied = [...events, text('assistant.text', 'Voice-fix is done.\nIt waits for you.', 3)];

    expect(model({ snapshot: snapshot({ mode: 'thinking' }), events }).line).toBe('Check the voice-fix session');
    expect(model({ snapshot: snapshot({ mode: 'speaking' }), events: replied }).line).toBe('Voice-fix is done. It waits for you.');
    for (const mode of ['idle', 'listening', 'transcribing'] as const) {
      expect(model({ snapshot: snapshot({ mode }), events: replied }).line).toBeNull();
    }
  });

  it('opens the chat with the recent conversation, newest last', () => {
    const events = Array.from({ length: 12 }, (_, index) => text(index % 2 ? 'assistant.text' : 'user.text', `message ${index}`, index));
    const chat = model({ events, chat: { open: true, sending: true, result: null } }).panel;

    expect(chat?.kind).toBe('chat');
    if (chat?.kind !== 'chat') return;
    expect(chat.sending).toBe(true);
    expect(chat.messages).toHaveLength(8);
    expect(chat.messages.at(-1)).toMatchObject({ role: 'assistant', text: 'message 11' });
  });

  it('keeps system notices out of the chat and the thinking line unless they are shown', () => {
    const notice = 'SYSTEM NOTICE, not from the user. Tell the user the following: Voice-fix needs you.';
    const events = [text('user.text', 'Hi', 1), text('assistant.text', 'Hello', 2), text('user.text', notice, 3)];
    const chat = model({ events, chat: { open: true, sending: false, result: null } }).panel;

    expect(chat?.kind === 'chat' ? chat.messages.map((m) => m.text) : null).toEqual(['Hi', 'Hello']);
    expect(model({ snapshot: snapshot({ mode: 'thinking' }), events }).line).toBe('Hi');

    const shown = model({ events, showSystemNotices: true, chat: { open: true, sending: false, result: null } }).panel;
    expect(shown?.kind === 'chat' ? shown.messages.at(-1)?.text : null).toBe(notice);
  });

  it('shows a waiting session when the chat is closed, and the chat wins when both apply', () => {
    const attention = { key: 's1:7', sessionId: 's1', title: 'AutoCAD', message: 'Pick one', options: ['Wait'], canAnswer: true, collapsed: false };

    expect(model({ attention }).panel).toEqual({ kind: 'attention', attention });
    expect(model({ attention }).attention).toEqual(attention);
    expect(model({ attention, chat: { open: true, sending: false, result: null } }).panel?.kind).toBe('chat');
    expect(model({ attention, chatAvailable: false, chat: { open: true, sending: false, result: null } }).panel?.kind).toBe('attention');
  });

  it('folds a collapsed card into the bar button', () => {
    const attention = { key: 's1:7', sessionId: 's1', title: 'AutoCAD', message: 'Pick one', options: ['Wait'], canAnswer: true, collapsed: true };
    const folded = model({ attention });

    expect(folded.panel).toBeNull();
    expect(folded.attention).toEqual(attention);
    expect(model({}).attention).toBeNull();
  });
});

describe('resolveDesktopVoiceBarWindow', () => {
  it('grows the window for an open panel', () => {
    expect(resolveDesktopVoiceBarWindow({ hasPanel: false, panelHeight: 300 })).toEqual(DESKTOP_VOICE_BAR_WINDOW);
    expect(resolveDesktopVoiceBarWindow({ hasPanel: true, panelHeight: 200 }).height).toBe(DESKTOP_VOICE_BAR_WINDOW.height + 8 + 200);
    expect(resolveDesktopVoiceBarWindow({ hasPanel: true, panelHeight: 0 }).height).toBeGreaterThan(DESKTOP_VOICE_BAR_WINDOW.height + 100);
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
