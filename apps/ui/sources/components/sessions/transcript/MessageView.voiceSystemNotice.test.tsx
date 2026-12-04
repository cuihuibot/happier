import React from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { UserTextMessage } from '@/sync/domains/messages/messageTypes';
import { voiceSettingsDefaults } from '@/sync/domains/settings/voiceSettings';
import { storage } from '@/sync/domains/state/storageStore';
import { installMessageViewCommonModuleMocks } from './messageViewTestHelpers';

installMessageViewCommonModuleMocks({
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key) => key });
    },
});

const notice = 'SYSTEM NOTICE, not from the user. Tell the user the following: Voice-fix needs you.';

function setShowSystemNotices(showSystemNotices: boolean) {
    const settings = storage.getState().settings;
    storage.setState({
        settings: { ...settings, voice: { ...voiceSettingsDefaults, ui: { ...voiceSettingsDefaults.ui, showSystemNotices } } },
    });
}

function renderedTexts(screen: Awaited<ReturnType<typeof renderScreen>>): string {
    return screen.findAllByType('Text' as any).map((node: any) => [node.props.children].flat().join('')).join('\n');
}

describe('MessageView voice system notices', () => {
    let previousState: ReturnType<typeof storage.getState>;
    beforeEach(() => { previousState = storage.getState(); });
    afterEach(() => {
        standardCleanup();
        storage.setState(previousState);
    });

    const message = {
        kind: 'user-text', id: 'notice', localId: 'notice', createdAt: 1, text: notice,
    } satisfies UserTextMessage;

    it('shows a system notice as a short note instead of a user message', async () => {
        setShowSystemNotices(false);
        const { MessageView } = await import('./MessageView');
        const screen = await renderScreen(<MessageView sessionId="voice" metadata={null} message={message} />);

        expect(screen.findByTestId('transcript-voice-system-notice:notice')).not.toBeNull();
        expect(renderedTexts(screen)).toContain('Voice-fix needs you.');
        expect(renderedTexts(screen)).not.toContain('SYSTEM NOTICE');
    });

    it('shows the full notice when system notices are shown', async () => {
        setShowSystemNotices(true);
        const { MessageView } = await import('./MessageView');
        const screen = await renderScreen(<MessageView sessionId="voice" metadata={null} message={message} />);

        expect(screen.findAllByTestId('transcript-voice-system-notice:notice')).toHaveLength(0);
    });
});
