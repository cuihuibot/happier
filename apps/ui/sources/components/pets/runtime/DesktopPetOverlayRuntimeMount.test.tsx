import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { PetCompanionActivityState } from '@/components/pets/state/buildPetCompanionActivityState';
import type { Settings } from '@/sync/domains/settings/settings';
import type { LocalSettings } from '@/sync/domains/settings/localSettings';

type AccountPetsSettingsSubset = Pick<
    Settings,
    'petsEnabled' | 'petsDesktopOverlayDefaultEnabled' | 'petsDesktopOverlayDefaultVisibilityMode'
>;

type LocalPetsSettingsSubset = Pick<
    LocalSettings,
    | 'petsEnabledOverride'
    | 'desktopPetOverlayEnabledOverride'
    | 'desktopPetOverlayVisibilityModeOverride'
    | 'desktopPetOverlayAnchor'
    | 'desktopPetOverlayLocked'
> & { petsCompanionSizeScale: number };

const desktopRuntimeProps = vi.hoisted(() => ({
    calls: [] as Record<string, unknown>[],
}));
const listenDesktopPetOverlayShowMainWindowRequestedMock = vi.hoisted(() =>
    vi.fn(async (_handler: (payload: { targetSessionId?: string }) => void | Promise<void>) => () => {}),
);
const executePetOverlayMainWindowActionMock = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
const createDefaultActionExecutorMock = vi.hoisted(() =>
    vi.fn(() => ({
        execute: executePetOverlayMainWindowActionMock,
    })),
);
const featureState = vi.hoisted(() => ({
    companionEnabled: true,
}));
const voiceBarState = vi.hoisted(() => ({
    current: { visible: false, model: null, window: { width: 380, height: 56 } } as {
        visible: boolean;
        model: Record<string, unknown> | null;
        window: { width: number; height: number };
    },
}));
const platformState = vi.hoisted(() => ({
    os: 'web',
    tauri: true,
}));
const activityState = vi.hoisted((): { current: PetCompanionActivityState } => ({
    current: {
        state: 'running',
        reason: 'running',
        sessionId: 'session-running',
        trayItems: [
            {
                id: 'running:session-running:live',
                dismissKey: 'running:session-running:live',
                sessionId: 'session-running',
                status: 'running',
                priority: 0,
                title: 'Running session',
                subtitle: null,
                activityAtMs: null,
                expiresAtMs: null,
                actions: {
                    open: true,
                    dismiss: true,
                    quickReply: true,
                },
            },
        ],
    },
}));
const accountSettingsState = vi.hoisted((): { current: AccountPetsSettingsSubset } => ({
    current: {
        petsEnabled: true,
        petsDesktopOverlayDefaultEnabled: true,
        petsDesktopOverlayDefaultVisibilityMode: 'alwaysWhenEnabled',
    },
}));
const localSettingsState = vi.hoisted((): { current: LocalPetsSettingsSubset } => ({
    current: {
        petsEnabledOverride: 'inherit',
        desktopPetOverlayEnabledOverride: 'inherit',
        desktopPetOverlayVisibilityModeOverride: 'inherit',
        desktopPetOverlayAnchor: 'bottomRight',
        desktopPetOverlayLocked: false,
        petsCompanionSizeScale: 1,
    },
}));

vi.mock('react-native', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-native')>();
    return {
        ...actual,
        Platform: {
            ...actual.Platform,
            get OS() {
                return platformState.os;
            },
        },
    };
});

vi.mock('@/utils/platform/tauri', () => ({
    isTauriDesktop: () => platformState.tauri,
}));

vi.mock('@/components/pets/desktop/runtime/DesktopPetOverlayRuntime', () => ({
    DesktopPetOverlayRuntime: (props: Record<string, unknown>) => {
        desktopRuntimeProps.calls.push(props);
        return React.createElement('DesktopPetOverlayRuntime', props);
    },
}));

vi.mock('@/components/pets/desktop/bridge/desktopPetOverlayBridge', () => ({
    listenDesktopPetOverlayShowMainWindowRequested: listenDesktopPetOverlayShowMainWindowRequestedMock,
}));

vi.mock('@/sync/ops/actions/defaultActionExecutor', () => ({
    createDefaultActionExecutor: createDefaultActionExecutorMock,
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/resolveServerIdForSessionIdFromLocalCache', () => ({
    resolveServerIdForSessionIdFromLocalCache: (sessionId: string) => (sessionId === 'session-from-tray' ? 'server-pets' : null),
}));

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: (featureId: string) => featureId === 'pets.companion' && featureState.companionEnabled,
}));

vi.mock('@/voice/desktop/useDesktopVoiceBar', () => ({
    useDesktopVoiceBar: () => voiceBarState.current,
}));
const voiceBarActionListener = vi.hoisted(() => vi.fn());
vi.mock('@/voice/desktop/desktopVoiceBarRuntime', () => ({
    useDesktopVoiceBarActionRequests: voiceBarActionListener,
}));

vi.mock('@/components/pets/state/usePetCompanionActivityState', () => ({
    usePetCompanionActivityState: () => activityState.current,
}));

vi.mock('@/components/pets/source/useSelectedPetPackage', () => ({
    useSelectedPetPackage: () => ({
        enabled: true,
        source: { kind: 'builtIn', petId: 'happier-cat' },
        fallback: null,
    }),
}));

vi.mock('@/sync/domains/state/storage', async (importOriginal) => {
    const { createStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
    const actual = await importOriginal<typeof import('@/sync/domains/state/storage')>();
    const { settingsDefaults } = await import('@/sync/domains/settings/settings');
    const { localSettingsDefaults } = await import('@/sync/domains/settings/localSettings');
    return createStorageModuleMock({
        importOriginal,
        overrides: {
            ...actual,
            useSettings: () => ({
                ...settingsDefaults,
                ...accountSettingsState.current,
            }),
            useLocalSettings: () => ({
                ...localSettingsDefaults,
                ...localSettingsState.current,
            }),
        },
    });
});

describe('DesktopPetOverlayRuntimeMount', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(12_000);
        activityState.current = {
            state: 'running',
            reason: 'running',
            sessionId: 'session-running',
            trayItems: [
                {
                    id: 'running:session-running:live',
                    dismissKey: 'running:session-running:live',
                    sessionId: 'session-running',
                    status: 'running',
                    priority: 0,
                    title: 'Running session',
                    subtitle: null,
                    activityAtMs: null,
                    expiresAtMs: null,
                    actions: {
                        open: true,
                        dismiss: true,
                        quickReply: true,
                    },
                },
            ],
        };
        listenDesktopPetOverlayShowMainWindowRequestedMock.mockResolvedValue(() => {});
        executePetOverlayMainWindowActionMock.mockResolvedValue({ ok: true });
    });

    afterEach(() => {
        vi.useRealTimers();
        standardCleanup();
        desktopRuntimeProps.calls = [];
        listenDesktopPetOverlayShowMainWindowRequestedMock.mockReset();
        executePetOverlayMainWindowActionMock.mockReset();
        createDefaultActionExecutorMock.mockClear();
        featureState.companionEnabled = true;
        voiceBarState.current = { visible: false, model: null, window: { width: 380, height: 56 } };
        voiceBarActionListener.mockClear();
        activityState.current = {
            state: 'running',
            reason: 'running',
            sessionId: 'session-running',
            trayItems: [
                {
                    id: 'running:session-running:live',
                    dismissKey: 'running:session-running:live',
                    sessionId: 'session-running',
                    status: 'running',
                    priority: 0,
                    title: 'Running session',
                    subtitle: null,
                    activityAtMs: null,
                    expiresAtMs: null,
                    actions: {
                        open: true,
                        dismiss: true,
                        quickReply: true,
                    },
                },
            ],
        };
        accountSettingsState.current = {
            petsEnabled: true,
            petsDesktopOverlayDefaultEnabled: true,
            petsDesktopOverlayDefaultVisibilityMode: 'alwaysWhenEnabled',
        };
        localSettingsState.current = {
            petsEnabledOverride: 'inherit',
            desktopPetOverlayEnabledOverride: 'inherit',
            desktopPetOverlayVisibilityModeOverride: 'inherit',
            desktopPetOverlayAnchor: 'bottomRight',
            desktopPetOverlayLocked: false,
            petsCompanionSizeScale: 1,
        };
        platformState.os = 'web';
        platformState.tauri = true;
        delete (globalThis as Partial<{ window: unknown }>).window;
    });

    it('mounts the desktop runtime without a hidden duplicate companion surface in the main app tree', async () => {
        const { DesktopPetOverlayRuntimeMount } = await import('./DesktopPetOverlayRuntimeMount');

        const screen = await renderScreen(<DesktopPetOverlayRuntimeMount />);

        expect(screen.findByTestId('pet-companion-state')).toBeNull();
        expect(desktopRuntimeProps.calls[0]).toMatchObject({
            visible: true,
            expanded: true,
            policy: {
                enabled: true,
                visibilityMode: 'alwaysWhenEnabled',
                alwaysOnTop: true,
                inputLocked: false,
                anchor: 'bottomRight',
            },
        });
        expect(desktopRuntimeProps.calls[0]?.window).toEqual({
            width: expect.any(Number),
            height: expect.any(Number),
        });
        expect((desktopRuntimeProps.calls[0]?.window as { width: number }).width).toBeGreaterThanOrEqual(320);
        expect((desktopRuntimeProps.calls[0]?.window as { height: number }).height).toBeGreaterThanOrEqual(280);
    });

    it('opens tray target sessions from native main-window requests in the main app runtime', async () => {
        let requestHandler: ((payload: { targetSessionId?: string }) => void | Promise<void>) | null = null;
        listenDesktopPetOverlayShowMainWindowRequestedMock.mockImplementation(async (handler) => {
            requestHandler = handler;
            return () => {};
        });
        const { DesktopPetOverlayRuntimeMount } = await import('./DesktopPetOverlayRuntimeMount');

        await renderScreen(<DesktopPetOverlayRuntimeMount />);

        expect(listenDesktopPetOverlayShowMainWindowRequestedMock).toHaveBeenCalledTimes(1);
        expect(createDefaultActionExecutorMock).toHaveBeenCalledWith(expect.objectContaining({
            resolveServerIdForSessionId: expect.any(Function),
            openSession: expect.any(Function),
        }));
        expect(requestHandler).not.toBeNull();

        await act(async () => {
            await requestHandler?.({ targetSessionId: 'session-from-tray' });
        });

        expect(executePetOverlayMainWindowActionMock).toHaveBeenCalledWith(
            'session.open',
            { sessionId: 'session-from-tray' },
            { defaultSessionId: 'session-from-tray' },
        );
    });

    it('shows the desktop pet overlay when enabled even if the companion is idle', async () => {
        activityState.current = {
            state: 'idle',
            reason: 'idle',
            sessionId: null,
            trayItems: [],
        };
        const { DesktopPetOverlayRuntimeMount } = await import('./DesktopPetOverlayRuntimeMount');

        const screen = await renderScreen(<DesktopPetOverlayRuntimeMount />);

        expect(screen.findByTestId('pet-companion-state')).toBeNull();
        expect(desktopRuntimeProps.calls[0]).toMatchObject({
            visible: true,
            expanded: false,
            policy: {
                enabled: true,
                visibilityMode: 'alwaysWhenEnabled',
            },
        });
        expect((desktopRuntimeProps.calls[0]?.window as { width: number }).width).toBeLessThan(192);
        expect((desktopRuntimeProps.calls[0]?.window as { height: number }).height).toBeLessThan(208);
    });

    it('sizes the compact desktop overlay window from the local companion size scale', async () => {
        activityState.current = {
            state: 'idle',
            reason: 'idle',
            sessionId: null,
            trayItems: [],
        };
        localSettingsState.current = {
            ...localSettingsState.current,
            petsCompanionSizeScale: 1.5,
        };
        const { DesktopPetOverlayRuntimeMount } = await import('./DesktopPetOverlayRuntimeMount');

        await renderScreen(<DesktopPetOverlayRuntimeMount />);

        expect(desktopRuntimeProps.calls[0]?.window).toEqual({
            width: 162,
            height: 174,
        });
    });

    it('keeps attention-or-active overlays visible for active idle sessions', async () => {
        activityState.current = {
            state: 'idle',
            reason: 'idle',
            sessionId: 'session-active-idle',
            trayItems: [],
        };
        accountSettingsState.current = {
            ...accountSettingsState.current,
            petsDesktopOverlayDefaultVisibilityMode: 'attentionOrActive',
        };
        const { DesktopPetOverlayRuntimeMount } = await import('./DesktopPetOverlayRuntimeMount');

        const screen = await renderScreen(<DesktopPetOverlayRuntimeMount />);

        expect(screen.findByTestId('pet-companion-state')).toBeNull();
        expect(desktopRuntimeProps.calls[0]).toMatchObject({
            visible: true,
            expanded: false,
            policy: {
                enabled: true,
                visibilityMode: 'attentionOrActive',
            },
        });
    });

    it('hides attention-or-active overlays when there is no active or attention-bearing session', async () => {
        activityState.current = {
            state: 'idle',
            reason: 'idle',
            sessionId: null,
            trayItems: [],
        };
        accountSettingsState.current = {
            ...accountSettingsState.current,
            petsDesktopOverlayDefaultVisibilityMode: 'attentionOrActive',
        };
        const { DesktopPetOverlayRuntimeMount } = await import('./DesktopPetOverlayRuntimeMount');

        await renderScreen(<DesktopPetOverlayRuntimeMount />);

        expect(desktopRuntimeProps.calls[0]).toMatchObject({
            visible: false,
            expanded: false,
            policy: {
                enabled: true,
                visibilityMode: 'attentionOrActive',
            },
        });
    });

    it('runs the overlay as the voice bar when no pet is shown and Happier is in the background', async () => {
        accountSettingsState.current = { ...accountSettingsState.current, petsEnabled: false };
        const model = { status: 'listening', line: null, shortcutLabel: '⌥ Space' };
        voiceBarState.current = { visible: true, model, window: { width: 380, height: 312 } };
        const { DesktopPetOverlayRuntimeMount } = await import('./DesktopPetOverlayRuntimeMount');

        await renderScreen(<DesktopPetOverlayRuntimeMount />);

        expect(voiceBarActionListener).toHaveBeenCalled();
        expect(desktopRuntimeProps.calls.at(-1)).toMatchObject({
            visible: true,
            expanded: false,
            nativeMouseTrackingEnabled: false,
            window: { width: 380, height: 312 },
            voiceBar: model,
            policy: { enabled: true, alwaysOnTop: true, inputLocked: false, anchor: 'bottomRight' },
        });
    });

    it('keeps the overlay hidden without a pet while the voice bar has nothing to show', async () => {
        accountSettingsState.current = { ...accountSettingsState.current, petsEnabled: false };
        const { DesktopPetOverlayRuntimeMount } = await import('./DesktopPetOverlayRuntimeMount');

        await renderScreen(<DesktopPetOverlayRuntimeMount />);

        expect(desktopRuntimeProps.calls.at(-1)).toMatchObject({ visible: false });
        expect(desktopRuntimeProps.calls.at(-1)?.voiceBar ?? null).toBeNull();
    });

    it('does not sync overlay state from inside the pet overlay window route', async () => {
        Object.defineProperty(globalThis, 'window', {
            value: {
                location: {
                    href: 'http://localhost:8081/desktop/pet-overlay?desktopPetOverlayWindow=1',
                },
            },
            configurable: true,
            writable: true,
        });
        const { DesktopPetOverlayRuntimeMount } = await import('./DesktopPetOverlayRuntimeMount');

        const screen = await renderScreen(<DesktopPetOverlayRuntimeMount />);

        expect(screen.findByTestId('pet-companion-state')).toBeNull();
        expect(desktopRuntimeProps.calls).toHaveLength(0);
    });

    it('does not mount the desktop overlay runtime in ordinary browser web', async () => {
        platformState.tauri = false;
        const { DesktopPetOverlayRuntimeMount } = await import('./DesktopPetOverlayRuntimeMount');

        const screen = await renderScreen(<DesktopPetOverlayRuntimeMount />);

        expect(screen.findByTestId('pet-companion-state')).toBeNull();
        expect(desktopRuntimeProps.calls).toHaveLength(0);
    });
});
