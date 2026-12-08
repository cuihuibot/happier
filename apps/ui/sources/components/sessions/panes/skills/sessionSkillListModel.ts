import type { SessionSkillCatalogItemV1 } from '@happier-dev/protocol';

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
