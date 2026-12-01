import * as React from 'react';

import { isTauriDesktop } from '@/utils/platform/tauri';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { syncDesktopPetOverlayState } from '../bridge/desktopPetOverlayBridge';
import type { DesktopPetOverlayPolicy } from '../policy/resolveDesktopPetOverlayPolicy';
import type { PetCompanionActivityModel } from '@/components/pets/activity';
import type { DesktopVoiceBarModel } from '@/voice/desktop/desktopVoiceBarModel';

export type DesktopPetOverlaySyncWindow = Readonly<{
    width: number;
    height: number;
}>;

export type DesktopPetOverlaySyncInput = Readonly<{
    visible: boolean;
    expanded: boolean;
    window: DesktopPetOverlaySyncWindow;
    nativeMouseTrackingEnabled: boolean;
    activity: PetCompanionActivityModel;
    /** Set when the overlay runs as the voice bar instead of showing a pet. */
    voiceBar?: DesktopVoiceBarModel | null;
    policy: DesktopPetOverlayPolicy;
}>;

export function useDesktopPetOverlaySync(input: DesktopPetOverlaySyncInput): void {
    React.useEffect(() => {
        if (!isTauriDesktop()) {
            return;
        }

        fireAndForget(syncDesktopPetOverlayState({
            visible: input.visible && input.policy.enabled,
            expanded: input.expanded,
            window: input.window,
            nativeMouseTrackingEnabled: input.nativeMouseTrackingEnabled,
            activity: input.activity,
            voiceBar: input.voiceBar ?? null,
            policy: {
                enabled: input.policy.enabled,
                alwaysOnTop: input.policy.alwaysOnTop,
                inputLocked: input.policy.inputLocked,
                anchor: input.policy.anchor,
            },
        }), {
            tag: 'DesktopPetOverlayRuntime.sync',
        });
    }, [
        input.expanded,
        input.activity,
        input.voiceBar?.status,
        input.voiceBar?.line,
        input.voiceBar?.shortcutLabel,
        input.nativeMouseTrackingEnabled,
        input.policy.alwaysOnTop,
        input.policy.anchor,
        input.policy.enabled,
        input.policy.inputLocked,
        input.visible,
        input.window.height,
        input.window.width,
    ]);
}
