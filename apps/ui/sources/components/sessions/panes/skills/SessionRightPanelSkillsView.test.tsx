import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createDeferred, flushHookEffects, renderScreen } from '@/dev/testkit';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const fetchSessionSkillCatalog = vi.hoisted(() => vi.fn());
const openTarget = vi.hoisted(() => vi.fn(() => true));

// The RPC transport and the placement effect are the boundaries; grouping, filtering, states and the
// target a press builds all run for real.
vi.mock('@/sync/ops/sessionCatalogs', () => ({
    fetchSessionSkillCatalog: (sessionId: string) => fetchSessionSkillCatalog(sessionId),
    readSessionSkillDefinition: vi.fn(),
}));
// Virtualization measures layout the test renderer never produces; every row is drawn instead.
vi.mock('@/components/ui/lists/flashListCompat/FlashListCompat', async () => {
    const ReactModule = await import('react');
    return {
        FlashList: (props: { data: ReadonlyArray<unknown>; keyExtractor: (item: any) => string; renderItem: (info: { item: any; index: number }) => React.ReactNode }) =>
            ReactModule.createElement(ReactModule.Fragment, null, props.data.map((item, index) =>
                ReactModule.createElement(ReactModule.Fragment, { key: props.keyExtractor(item) }, props.renderItem({ item, index })))),
        flashListRuntime: { usingFallback: true },
    };
});
vi.mock('@/components/sessions/panes/open/useOpenSessionTarget', () => ({
    useOpenSessionTarget: () => openTarget,
}));

const projectSkill = {
    id: 'claude:projectSettings:review', name: 'review', description: 'Reviews a diff', origin: 'vendor',
    source: 'projectSettings', path: '/repo/.claude/skills/review/SKILL.md',
};
const builtInSkill = { id: 'claude:built-in:init', name: 'init', origin: 'vendor', source: 'built-in' };

async function renderView() {
    const { SessionRightPanelSkillsView } = await import('./SessionRightPanelSkillsView');
    const screen = await renderScreen(<SessionRightPanelSkillsView sessionId="s1" scopeId="scope-1" />);
    await flushHookEffects();
    return screen;
}

describe('SessionRightPanelSkillsView', () => {
    beforeEach(async () => {
        fetchSessionSkillCatalog.mockReset();
        openTarget.mockClear();
        (await import('./useSessionSkillCatalog')).resetSessionSkillCatalogCacheForTests();
    });

    it('lists loaded skills by origin, filters them, and opens the pressed one for review', async () => {
        fetchSessionSkillCatalog.mockResolvedValue({ skills: [builtInSkill, projectSkill], mentionable: false });
        const screen = await renderView();

        expect(screen.findByTestId('session-skills-row:review')).not.toBeNull();
        expect(screen.findByTestId('session-skills-row:init')).not.toBeNull();

        await act(async () => { screen.changeTextByTestId('session-skills-search', 'diff'); });
        expect(screen.findByTestId('session-skills-row:review')).not.toBeNull();
        expect(screen.findByTestId('session-skills-row:init')).toBeNull();

        await act(async () => { screen.pressByTestId('session-skills-row:review'); });
        expect(openTarget).toHaveBeenCalledWith({
            kind: 'skill',
            skill: {
                name: 'review',
                source: 'projectSettings',
                path: '/repo/.claude/skills/review/SKILL.md',
                description: 'Reviews a diff',
            },
        });

        await act(async () => { screen.changeTextByTestId('session-skills-search', 'zzz'); });
        expect(screen.findByTestId('session-skills-empty')).not.toBeNull();
    });

    it('keeps the last good listing when a refresh fails, and says so', async () => {
        fetchSessionSkillCatalog.mockResolvedValueOnce({ skills: [projectSkill] });
        const screen = await renderView();
        expect(screen.findByTestId('session-skills-row:review')).not.toBeNull();

        const refresh = createDeferred<unknown>();
        fetchSessionSkillCatalog.mockReturnValueOnce(refresh.promise);
        await act(async () => { screen.pressByTestId('session-skills-refresh'); });
        await act(async () => { refresh.reject(new Error('offline')); });
        await flushHookEffects();

        expect(screen.findByTestId('session-skills-row:review')).not.toBeNull();
        expect(screen.findByTestId('session-skills-stale')).not.toBeNull();
    });

    it('shows an error with retry before any listing, and the unsupported state for agents without one', async () => {
        fetchSessionSkillCatalog.mockRejectedValueOnce(new Error('offline'));
        const screen = await renderView();
        expect(screen.findByTestId('session-skills-error')).not.toBeNull();

        fetchSessionSkillCatalog.mockResolvedValueOnce({ skills: [], unsupported: true });
        await act(async () => { screen.pressByTestId('session-skills-refresh'); });
        await flushHookEffects();
        expect(screen.findByTestId('session-skills-unsupported')).not.toBeNull();
    });
});
