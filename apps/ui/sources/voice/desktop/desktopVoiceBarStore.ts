import { create } from 'zustand';

import type { DesktopVoiceBarChatResult, DesktopVoiceBarInboxView } from './desktopVoiceBarModel';

export const DESKTOP_VOICE_BAR_MAX_PANEL_HEIGHT = 480;
const NOTIFICATION_KEY_LIMIT = 100;

type DesktopVoiceBarState = Readonly<{
  chatOpen: boolean;
  chatSending: boolean;
  chatResult: DesktopVoiceBarChatResult | null;
  /** The notification list or one notification; shares the panel with the chat. */
  inbox: DesktopVoiceBarInboxView | null;
  /** Notification keys are session plus latest message, so a newer reply is unread and listed again. */
  seenNotificationKeys: readonly string[];
  dismissedNotificationKeys: readonly string[];
  /** Measured by the overlay, which cannot size its own window. */
  panelHeight: number;
  setChatOpen: (open: boolean) => void;
  startChatSend: () => void;
  finishChatSend: (result: DesktopVoiceBarChatResult) => void;
  setInboxOpen: (open: boolean) => void;
  openNotification: (key: string) => void;
  backToInbox: () => void;
  dismissNotification: (key: string) => void;
  markNotificationsRead: (keys: readonly string[]) => void;
  setPanelHeight: (height: number) => void;
  reset: () => void;
}>;

const INITIAL = {
  chatOpen: false,
  chatSending: false,
  chatResult: null,
  inbox: null as DesktopVoiceBarInboxView | null,
  seenNotificationKeys: [] as readonly string[],
  dismissedNotificationKeys: [] as readonly string[],
  panelHeight: 0,
};

function remember(existing: readonly string[], keys: readonly string[]): readonly string[] {
  const added = keys.filter((key) => key && !existing.includes(key));
  return added.length === 0 ? existing : [...existing, ...added].slice(-NOTIFICATION_KEY_LIMIT);
}

export const useDesktopVoiceBarStore = create<DesktopVoiceBarState>((set) => ({
  ...INITIAL,
  setChatOpen: (open) => set(open ? { chatOpen: true, inbox: null } : { chatOpen: false }),
  startChatSend: () => set({ chatSending: true }),
  finishChatSend: (result) => set({ chatSending: false, chatResult: result }),
  setInboxOpen: (open) => set(open ? { inbox: { kind: 'list' }, chatOpen: false } : { inbox: null }),
  openNotification: (key) => set((state) => ({
    inbox: { kind: 'notification', key },
    chatOpen: false,
    seenNotificationKeys: remember(state.seenNotificationKeys, [key]),
  })),
  backToInbox: () => set({ inbox: { kind: 'list' } }),
  dismissNotification: (key) => set((state) => ({
    dismissedNotificationKeys: remember(state.dismissedNotificationKeys, [key]),
    seenNotificationKeys: remember(state.seenNotificationKeys, [key]),
  })),
  markNotificationsRead: (keys) => set((state) => ({ seenNotificationKeys: remember(state.seenNotificationKeys, keys) })),
  setPanelHeight: (height) => set({
    panelHeight: Number.isFinite(height) ? Math.max(0, Math.min(DESKTOP_VOICE_BAR_MAX_PANEL_HEIGHT, Math.ceil(height))) : 0,
  }),
  reset: () => set(INITIAL),
}));
