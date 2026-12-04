import { afterEach, describe, expect, it, vi } from 'vitest';

import { parseDesktopVoiceBarAction, runDesktopVoiceBarAction, type DesktopVoiceBarActionDeps } from './desktopVoiceBarActions';
import { useDesktopVoiceBarStore } from './desktopVoiceBarStore';

type Snapshot = ReturnType<DesktopVoiceBarActionDeps['getSnapshot']>;

function createDeps(snapshot: Partial<Snapshot>, overrides: Partial<DesktopVoiceBarActionDeps> = {}) {
  const deps = {
    providerId: 'local_conversation',
    getSnapshot: () => ({
      adapterId: 'local_conversation',
      sessionId: 'voice-1',
      status: 'connected',
      mode: 'idle',
      canStop: true,
      ...snapshot,
    }) as Snapshot,
    startVoice: vi.fn(async () => {}),
    toggleLocalTurn: vi.fn(async (_sessionId: string) => {}),
    stopVoice: vi.fn(async () => {}),
    interrupt: vi.fn(async (_sessionId: string) => {}),
    sendChatText: vi.fn(async (_text: string) => ({ ok: true }) as const),
    answerSession: vi.fn(async (_sessionId: string, _option: string) => {}),
    ...overrides,
  } satisfies DesktopVoiceBarActionDeps;
  return deps;
}

describe('desktop voice bar actions', () => {
  afterEach(() => {
    useDesktopVoiceBarStore.getState().reset();
  });

  it('accepts only well-formed actions from the overlay', () => {
    expect(parseDesktopVoiceBarAction({ kind: 'primary' })).toEqual({ kind: 'primary' });
    expect(parseDesktopVoiceBarAction({ kind: 'sendText', text: 'hi', requestId: 'r1' })).toEqual({ kind: 'sendText', text: 'hi', requestId: 'r1' });
    expect(parseDesktopVoiceBarAction({ kind: 'sendText', text: 3, requestId: 'r1' })).toBeNull();
    expect(parseDesktopVoiceBarAction({ kind: 'answer', sessionId: 's1' })).toBeNull();
    expect(parseDesktopVoiceBarAction({ kind: 'setInboxOpen', open: true })).toEqual({ kind: 'setInboxOpen', open: true });
    expect(parseDesktopVoiceBarAction({ kind: 'setInboxOpen' })).toBeNull();
    expect(parseDesktopVoiceBarAction({ kind: 'openNotification', key: 's1:7' })).toEqual({ kind: 'openNotification', key: 's1:7' });
    expect(parseDesktopVoiceBarAction({ kind: 'openNotification', key: '' })).toBeNull();
    expect(parseDesktopVoiceBarAction({ kind: 'backToInbox' })).toEqual({ kind: 'backToInbox' });
    expect(parseDesktopVoiceBarAction({ kind: 'dismissNotification', key: 's1:7' })).toEqual({ kind: 'dismissNotification', key: 's1:7' });
    expect(parseDesktopVoiceBarAction({ kind: 'markAllRead', keys: ['s1:7', 3, 's2:8'] })).toEqual({ kind: 'markAllRead', keys: ['s1:7', 's2:8'] });
    expect(parseDesktopVoiceBarAction({ kind: 'markAllRead' })).toBeNull();
    expect(parseDesktopVoiceBarAction({ kind: 'launchMissiles' })).toBeNull();
    expect(parseDesktopVoiceBarAction(null)).toBeNull();
  });

  it('runs the primary button the way the voice panel does', async () => {
    const listening = createDeps({ mode: 'listening' });
    await runDesktopVoiceBarAction({ kind: 'primary' }, listening);
    expect(listening.toggleLocalTurn).toHaveBeenCalledWith('voice-1');

    const between = createDeps({ mode: 'idle' });
    await runDesktopVoiceBarAction({ kind: 'primary' }, between);
    expect(between.toggleLocalTurn).toHaveBeenCalledWith('voice-1');

    const thinking = createDeps({ mode: 'thinking' });
    await runDesktopVoiceBarAction({ kind: 'primary' }, thinking);
    expect(thinking.stopVoice).toHaveBeenCalled();

    const off = createDeps({ status: 'disconnected', sessionId: null, canStop: false });
    await runDesktopVoiceBarAction({ kind: 'primary' }, off);
    expect(off.startVoice).toHaveBeenCalled();
  });

  it('discards a recording or cancels a turn without ending voice, and ends voice on request', async () => {
    const deps = createDeps({ mode: 'speaking' });
    await runDesktopVoiceBarAction({ kind: 'discard' }, deps);
    await runDesktopVoiceBarAction({ kind: 'cancelTurn' }, deps);
    expect(deps.interrupt).toHaveBeenCalledTimes(2);
    expect(deps.interrupt).toHaveBeenCalledWith('voice-1');
    expect(deps.stopVoice).not.toHaveBeenCalled();

    await runDesktopVoiceBarAction({ kind: 'endVoice' }, deps);
    expect(deps.stopVoice).toHaveBeenCalled();
  });

  it('sends typed chat text and reports the result back to the bar', async () => {
    const deps = createDeps({});
    await runDesktopVoiceBarAction({ kind: 'sendText', text: '  check the build  ', requestId: 'r1' }, deps);
    expect(deps.sendChatText).toHaveBeenCalledWith('check the build');
    expect(useDesktopVoiceBarStore.getState().chatResult).toEqual({ requestId: 'r1', ok: true, error: null });
    expect(useDesktopVoiceBarStore.getState().chatSending).toBe(false);

    const failing = createDeps({}, { sendChatText: vi.fn(async () => ({ ok: false, message: 'Voice is unavailable' }) as const) });
    await runDesktopVoiceBarAction({ kind: 'sendText', text: 'hello', requestId: 'r2' }, failing);
    expect(useDesktopVoiceBarStore.getState().chatResult).toEqual({ requestId: 'r2', ok: false, error: 'Voice is unavailable' });
  });

  it('answers a waiting session with the chosen option', async () => {
    const deps = createDeps({});
    await runDesktopVoiceBarAction({ kind: 'answer', sessionId: 's1', option: 'Wait for the user' }, deps);
    expect(deps.answerSession).toHaveBeenCalledWith('s1', 'Wait for the user');
  });

  it('keeps chat and panel size as bar state', async () => {
    const deps = createDeps({});
    await runDesktopVoiceBarAction({ kind: 'setChatOpen', open: true }, deps);
    await runDesktopVoiceBarAction({ kind: 'panelHeight', height: 5000 }, deps);
    const state = useDesktopVoiceBarStore.getState();
    expect(state.chatOpen).toBe(true);
    expect(state.panelHeight).toBe(480);
  });

  it('shares the panel between the chat and the notification list', async () => {
    const deps = createDeps({});
    await runDesktopVoiceBarAction({ kind: 'setChatOpen', open: true }, deps);
    await runDesktopVoiceBarAction({ kind: 'setInboxOpen', open: true }, deps);
    expect(useDesktopVoiceBarStore.getState()).toMatchObject({ chatOpen: false, inbox: { kind: 'list' } });

    await runDesktopVoiceBarAction({ kind: 'setChatOpen', open: true }, deps);
    expect(useDesktopVoiceBarStore.getState()).toMatchObject({ chatOpen: true, inbox: null });
  });

  it('marks a notification read when it is opened, and goes back to the list', async () => {
    const deps = createDeps({});
    await runDesktopVoiceBarAction({ kind: 'openNotification', key: 's1:7' }, deps);
    expect(useDesktopVoiceBarStore.getState()).toMatchObject({ inbox: { kind: 'notification', key: 's1:7' } });
    expect(useDesktopVoiceBarStore.getState().seenNotificationKeys).toContain('s1:7');

    await runDesktopVoiceBarAction({ kind: 'backToInbox' }, deps);
    expect(useDesktopVoiceBarStore.getState().inbox).toEqual({ kind: 'list' });

    await runDesktopVoiceBarAction({ kind: 'setInboxOpen', open: false }, deps);
    expect(useDesktopVoiceBarStore.getState().inbox).toBeNull();
  });

  it('dismisses notifications and marks them all read', async () => {
    const deps = createDeps({});
    await runDesktopVoiceBarAction({ kind: 'dismissNotification', key: 's1:7' }, deps);
    await runDesktopVoiceBarAction({ kind: 'markAllRead', keys: ['s2:8', 's3:9'] }, deps);
    const state = useDesktopVoiceBarStore.getState();
    expect(state.dismissedNotificationKeys).toEqual(['s1:7']);
    expect(state.seenNotificationKeys).toEqual(expect.arrayContaining(['s1:7', 's2:8', 's3:9']));
  });

  it('returns to the list after answering from a notification', async () => {
    const deps = createDeps({});
    await runDesktopVoiceBarAction({ kind: 'openNotification', key: 's1:7' }, deps);
    await runDesktopVoiceBarAction({ kind: 'answer', sessionId: 's1', option: 'Go' }, deps);
    expect(deps.answerSession).toHaveBeenCalledWith('s1', 'Go');
    expect(useDesktopVoiceBarStore.getState().inbox).toEqual({ kind: 'list' });
  });
});
