import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

const isTauriDesktopState = vi.hoisted(() => ({ value: true }));
const syncDesktopPetOverlayState = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('@/utils/platform/tauri', async () => {
    const actual = await vi.importActual<typeof import('@/utils/platform/tauri')>('@/utils/platform/tauri');
    return {
        ...actual,
        isTauriDesktop: () => isTauriDesktopState.value,
    };
});

vi.mock('../bridge/desktopPetOverlayBridge', () => ({
    syncDesktopPetOverlayState,
}));

const idleActivity = {
    state: 'idle',
    reason: 'idle',
    sessionId: null,
    trayItems: [],
} as const;

describe('DesktopPetOverlayRuntime', () => {
    afterEach(() => {
        isTauriDesktopState.value = true;
        syncDesktopPetOverlayState.mockClear();
    });

    it('syncs a disabled policy as hidden even when the source model is visible', async () => {
        const { DesktopPetOverlayRuntime } = await import('./DesktopPetOverlayRuntime');

        await renderScreen(
            <DesktopPetOverlayRuntime
                visible={true}
                expanded={false}
                window={{ width: 192, height: 208 }}
                nativeMouseTrackingEnabled={false}
                activity={idleActivity}
                policy={{
                    enabled: false,
                    visibilityMode: 'alwaysWhenEnabled',
                    alwaysOnTop: true,
                    inputLocked: false,
                    anchor: 'bottomRight',
                }}
            />,
        );

        expect(syncDesktopPetOverlayState).toHaveBeenCalledWith({
            visible: false,
            expanded: false,
            window: { width: 192, height: 208 },
            nativeMouseTrackingEnabled: false,
            activity: idleActivity,
            voiceBar: null,
            policy: {
                enabled: false,
                alwaysOnTop: true,
                inputLocked: false,
                anchor: 'bottomRight',
            },
        });
    });

    it('re-syncs when the voice bar opens a panel', async () => {
        const { DesktopPetOverlayRuntime } = await import('./DesktopPetOverlayRuntime');
        const policy = { enabled: true, visibilityMode: 'alwaysWhenEnabled', alwaysOnTop: true, inputLocked: false, anchor: 'bottomRight' } as const;
        const bar = { status: 'listening', line: null, shortcutLabel: null, panel: null } as any;
        const render = (voiceBar: unknown) => (
            <DesktopPetOverlayRuntime
                visible
                expanded={false}
                window={{ width: 380, height: 56 }}
                nativeMouseTrackingEnabled={false}
                activity={idleActivity}
                voiceBar={voiceBar as any}
                policy={policy}
            />
        );
        const screen = await renderScreen(render(bar));
        syncDesktopPetOverlayState.mockClear();

        await screen.update(render({ ...bar, panel: { kind: 'chat', messages: [], sending: false, result: null } }));

        expect(syncDesktopPetOverlayState).toHaveBeenCalledWith(expect.objectContaining({
            voiceBar: expect.objectContaining({ panel: expect.objectContaining({ kind: 'chat' }) }),
        }));
    });

    it('does not sync outside the Tauri desktop shell', async () => {
        isTauriDesktopState.value = false;
        const { DesktopPetOverlayRuntime } = await import('./DesktopPetOverlayRuntime');

        await renderScreen(
            <DesktopPetOverlayRuntime
                visible={true}
                expanded={false}
                window={{ width: 192, height: 208 }}
                nativeMouseTrackingEnabled={false}
                activity={idleActivity}
                policy={{
                    enabled: true,
                    visibilityMode: 'alwaysWhenEnabled',
                    alwaysOnTop: true,
                    inputLocked: false,
                    anchor: 'bottomRight',
                }}
            />,
        );

        expect(syncDesktopPetOverlayState).not.toHaveBeenCalled();
    });
});
