import type { SessionSkillCatalogItemV1, SkillRegistryEntryV1 } from '@happier-dev/protocol';

import { t } from '@/text';

export type SkillSourceGroup = 'project' | 'local' | 'user' | 'managed' | 'plugin' | 'builtIn' | 'other';

const GROUP_ORDER: ReadonlyArray<SkillSourceGroup> = ['project', 'local', 'user', 'managed', 'plugin', 'builtIn', 'other'];

/** Folds a provider's own load-source spelling into the few origins a reviewer cares about. */
export function resolveSkillSourceGroup(source: string | undefined): SkillSourceGroup {
    switch ((source ?? '').trim().toLowerCase()) {
        case 'projectsettings':
        case 'project':
            return 'project';
        case 'localsettings':
        case 'local':
            return 'local';
        case 'usersettings':
        case 'user':
            return 'user';
        case 'policysettings':
        case 'managed':
            return 'managed';
        case 'plugin':
            return 'plugin';
        case 'built-in':
        case 'builtin':
        case 'bundled':
            return 'builtIn';
        default:
            return 'other';
    }
}

export function skillSourceGroupLabel(group: SkillSourceGroup): string {
    switch (group) {
        case 'project': return t('session.rightPanel.skills.sources.project');
        case 'local': return t('session.rightPanel.skills.sources.local');
        case 'user': return t('session.rightPanel.skills.sources.user');
        case 'managed': return t('session.rightPanel.skills.sources.managed');
        case 'plugin': return t('session.rightPanel.skills.sources.plugin');
        case 'builtIn': return t('session.rightPanel.skills.sources.builtIn');
        default: return t('session.rightPanel.skills.sources.other');
    }
}

export type SkillListRow =
    | Readonly<{ kind: 'header'; key: string; group: SkillSourceGroup; count: number }>
    | Readonly<{ kind: 'skill'; key: string; group: SkillSourceGroup; skill: SessionSkillCatalogItemV1 }>;

function matchesQuery(skill: SessionSkillCatalogItemV1, query: string): boolean {
    if (!query) return true;
    return [skill.name, skill.displayName, skill.description]
        .some((value) => typeof value === 'string' && value.toLowerCase().includes(query));
}

/** Filters by name/description, then groups by origin (project first, built-ins last), names sorted. */
export function buildSkillListRows(
    skills: ReadonlyArray<SessionSkillCatalogItemV1>,
    rawQuery: string,
): ReadonlyArray<SkillListRow> {
    const query = rawQuery.trim().toLowerCase();
    const byGroup = new Map<SkillSourceGroup, SessionSkillCatalogItemV1[]>();
    for (const skill of skills) {
        if (skill.enabled === false || !matchesQuery(skill, query)) continue;
        const group = resolveSkillSourceGroup(skill.source);
        const bucket = byGroup.get(group);
        if (bucket) bucket.push(skill);
        else byGroup.set(group, [skill]);
    }
    const rows: SkillListRow[] = [];
    for (const group of GROUP_ORDER) {
        const bucket = byGroup.get(group);
        if (!bucket || bucket.length === 0) continue;
        bucket.sort((a, b) => a.name.localeCompare(b.name));
        rows.push({ kind: 'header', key: `header:${group}`, group, count: bucket.length });
        bucket.forEach((skill, index) => {
            rows.push({ kind: 'skill', key: `skill:${group}:${skill.id ?? skill.path ?? skill.name}:${index}`, group, skill });
        });
    }
    return rows;
}

export type SkillRegistryBadgeTone = 'accent' | 'warning' | 'muted';

/** The short status a skill row shows next to its name, from the session machine's registry status. */
export function skillRegistryBadge(
    entry: SkillRegistryEntryV1 | undefined,
    options: Readonly<{ loadedInSession?: boolean }> = {},
): Readonly<{ label: string; tone: SkillRegistryBadgeTone }> | null {
    if (!entry) return null;
    if (entry.pullRequest?.state === 'open') {
        return { label: t('session.rightPanel.skills.registry.badges.inReview'), tone: 'warning' };
    }
    switch (entry.state) {
        case 'update_available':
            return {
                label: t('session.rightPanel.skills.registry.badges.update', { version: entry.latestVersion ?? '' }),
                tone: 'accent',
            };
        case 'modified':
            return { label: t('session.rightPanel.skills.registry.badges.edited'), tone: 'warning' };
        case 'unmanaged':
            return { label: t('session.rightPanel.skills.registry.badges.differs'), tone: 'warning' };
        case 'not_installed':
            return { label: t('session.rightPanel.skills.registry.badges.notInstalled'), tone: 'muted' };
        case 'up_to_date':
            if (options.loadedInSession === false) {
                return { label: t('session.rightPanel.skills.registry.badges.nextSession'), tone: 'muted' };
            }
            return entry.installedVersion ? { label: `v${entry.installedVersion}`, tone: 'muted' } : null;
        default:
            return entry.installedVersion ? { label: `v${entry.installedVersion}`, tone: 'muted' } : null;
    }
}

/**
 * Registry skills the session has not loaded: published ones not installed on its machine, and ones
 * installed since the session started (the agent loads them in its next session).
 */
export function buildRegistryOnlyEntries(
    entries: ReadonlyArray<SkillRegistryEntryV1>,
    loadedNames: ReadonlySet<string>,
    rawQuery: string,
): ReadonlyArray<SkillRegistryEntryV1> {
    const query = rawQuery.trim().toLowerCase();
    return entries
        .filter((entry) => entry.state !== 'local_only' && !loadedNames.has(entry.name))
        .filter((entry) => !query || [entry.name, entry.description]
            .some((value) => typeof value === 'string' && value.toLowerCase().includes(query)))
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name));
}
