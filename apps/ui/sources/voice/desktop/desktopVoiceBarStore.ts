import { create } from 'zustand';

import type { DesktopVoiceBarChatResult } from './desktopVoiceBarModel';

export const DESKTOP_VOICE_BAR_MAX_PANEL_HEIGHT = 480;


type DesktopVoiceBarState = Readonly<{
  chatOpen: boolean;
  chatSending: boolean;
  chatResult: DesktopVoiceBarChatResult | null;
  /** Collapsed cards stay collapsed until that session has a newer message, which has a new key. */
  collapsedAttentionKeys: readonly string[];
  /** Measured by the overlay, which cannot size its own window. */
  panelHeight: number;
  setChatOpen: (open: boolean) => void;
  startChatSend: () => void;
  finishChatSend: (result: DesktopVoiceBarChatResult) => void;
  setAttentionCollapsed: (key: string, collapsed: boolean) => void;
  setPanelHeight: (height: number) => void;
  reset: () => void;
}>;

const INITIAL = {
  chatOpen: false,
  chatSending: false,
  chatResult: null,
  collapsedAttentionKeys: [] as readonly string[],
  panelHeight: 0,
};

export const useDesktopVoiceBarStore = create<DesktopVoiceBarState>((set) => ({
  ...INITIAL,
  setChatOpen: (open) => set({ chatOpen: open }),
  startChatSend: () => set({ chatSending: true }),
  finishChatSend: (result) => set({ chatSending: false, chatResult: result }),
  setAttentionCollapsed: (key, collapsed) => set((state) => {
    const without = state.collapsedAttentionKeys.filter((existing) => existing !== key);
    return { collapsedAttentionKeys: collapsed ? [...without.slice(-49), key] : without };
  }),
  setPanelHeight: (height) => set({
    panelHeight: Number.isFinite(height) ? Math.max(0, Math.min(DESKTOP_VOICE_BAR_MAX_PANEL_HEIGHT, Math.ceil(height))) : 0,
  }),
  reset: () => set(INITIAL),
}));
