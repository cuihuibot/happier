import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { flushHookEffects, renderScreen } from '@/dev/testkit';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const readSessionSkillDefinition = vi.hoisted(() => vi.fn());
const fetchSkillRegistryStatus = vi.hoisted(() => vi.fn());
const submitRegistrySkill = vi.hoisted(() => vi.fn());
const modal = vi.hoisted(() => ({ prompt: vi.fn(), alert: vi.fn(), confirm: vi.fn() }));

vi.mock('@/sync/ops/sessionCatalogs', () => ({
    fetchSessionSkillCatalog: vi.fn(),
    readSessionSkillDefinition: (sessionId: string, path: string) => readSessionSkillDefinition(sessionId, path),
    fetchSkillRegistryStatus: (sessionId: string) => fetchSkillRegistryStatus(sessionId),
    installRegistrySkill: vi.fn(),
    submitRegistrySkill: (...args: unknown[]) => submitRegistrySkill(...args),
}));
vi.mock('@/modal', () => ({ Modal: modal }));
vi.mock('@/components/markdown/MarkdownView', async () => {
    const ReactModule = await import('react');
    return { MarkdownView: (props: { markdown: string }) => ReactModule.createElement('MarkdownView', { testID: 'markdown', markdown: props.markdown }) };
});

const PATH = '/repo/.claude/skills/review/SKILL.md';
const CONTENT = '---\nname: review\ndescription: Reviews a diff\n---\n# Review\n\nSteps.';

async function renderDetails(props: Partial<{ path: string; source: string }>) {
    const { SessionSkillDetailsView } = await import('./SessionSkillDetailsView');
    const screen = await renderScreen(<SessionSkillDetailsView sessionId="s1" name="review" {...props} />);
    await flushHookEffects();
    return screen;
}

describe('SessionSkillDetailsView', () => {
    beforeEach(async () => {
        readSessionSkillDefinition.mockReset();
        fetchSkillRegistryStatus.mockReset();
        fetchSkillRegistryStatus.mockResolvedValue({ ok: false, errorCode: 'registry_not_configured' });
        submitRegistrySkill.mockReset();
        Object.values(modal).forEach((fn) => fn.mockReset());
        (await import('./sessionSkillRegistryStore')).resetSkillRegistryStoreForTests();
    });

    it('renders the body as markdown apart from its frontmatter, with the raw file one toggle away', async () => {
        readSessionSkillDefinition.mockResolvedValue({
            ok: true,
            skill: { name: 'review', path: PATH, content: CONTENT, sizeBytes: 9000, truncated: true },
        });
        const screen = await renderDetails({ path: PATH, source: 'projectSettings' });

        expect(readSessionSkillDefinition).toHaveBeenCalledWith('s1', PATH);
        expect(screen.findByTestId('markdown')?.props.markdown).toBe('# Review\n\nSteps.');
        expect(screen.findByTestId('session-skill-details-truncated')).not.toBeNull();

        await act(async () => { screen.pressByTestId('session-skill-details-mode:source'); });
        expect(screen.findByTestId('session-skill-details-source')?.props.children).toBe(CONTENT);
    });

    it('explains a built-in skill without reading anything, and a skill no longer loaded', async () => {
        const builtIn = await renderDetails({ source: 'built-in' });
        expect(builtIn.findByTestId('session-skill-details-no-file')).not.toBeNull();
        expect(readSessionSkillDefinition).not.toHaveBeenCalled();

        readSessionSkillDefinition.mockResolvedValue({ ok: false, errorCode: 'skill_not_in_catalog' });
        const gone = await renderDetails({ path: PATH });
        expect(gone.findByTestId('session-skill-details-failed')).not.toBeNull();
    });

    it('submits local edits for review with the reviewer-facing summary', async () => {
        readSessionSkillDefinition.mockResolvedValue({
            ok: true,
            skill: { name: 'review', path: PATH, content: CONTENT, sizeBytes: 10, truncated: false },
        });
        const modified = {
            name: 'review',
            state: 'modified',
            installedVersion: '1.0.0',
            latestVersion: '1.0.0',
            localChanges: { edited: ['SKILL.md'], added: [], deleted: [] },
        };
        fetchSkillRegistryStatus.mockResolvedValue({
            ok: true, registry: { source: 'acme/skills', canSubmit: true }, skills: [modified],
        });
        const screen = await renderDetails({ path: PATH, source: 'userSettings' });
        expect(screen.findByTestId('skill-registry-changes')?.props.children).toBe('~ SKILL.md');
        expect(screen.findByTestId('skill-registry-replace')).not.toBeNull();

        modal.prompt.mockResolvedValue('  Clarify steps  ');
        submitRegistrySkill.mockResolvedValue({
            ok: true, name: 'review', version: '1.0.1',
            pullRequest: { number: 3, url: 'https://github.com/acme/skills/pull/3', state: 'open' },
        });
        fetchSkillRegistryStatus.mockResolvedValue({
            ok: true,
            registry: { source: 'acme/skills', canSubmit: true },
            skills: [{ ...modified, pullRequest: { number: 3, url: 'https://github.com/acme/skills/pull/3', state: 'open', version: '1.0.1' } }],
        });
        await act(async () => { screen.pressByTestId('skill-registry-submit'); });
        await flushHookEffects();

        expect(submitRegistrySkill).toHaveBeenCalledWith('s1', 'review', 'Clarify steps');
        expect(modal.alert).toHaveBeenCalledTimes(1);
        expect(screen.findByTestId('skill-registry-pr')).not.toBeNull();
        expect(screen.findByTestId('skill-registry-submit')).toBeNull();
    });
});
