/**
 * One loaded skill, opened for review as a details tab.
 *
 * It carries what the listing already said about the skill so the tab can show its name, origin and
 * description before (or without) reading the definition file. `path` is the definition file the
 * session's own listing reported; a skill without one (a built-in) is shown from this metadata alone.
 */
export type SessionSkillDetailsResource = Readonly<{
    kind: 'skill';
    sessionId: string;
    name: string;
    source?: string;
    path?: string;
    description?: string;
}>;

export type SessionSkillDetailsTab = Readonly<{
    key: string;
    kind: 'skill';
    title: string;
    resource: SessionSkillDetailsResource;
}>;

export type SessionSkillDetailsTarget = Omit<SessionSkillDetailsResource, 'kind' | 'sessionId'>;

function nonBlank(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}

/** Keyed by the definition file when there is one, so opening the same skill twice reuses its tab. */
export function createSessionSkillDetailsTab(sessionId: string, skill: SessionSkillDetailsTarget): SessionSkillDetailsTab | null {
    const name = nonBlank(skill.name);
    const id = nonBlank(sessionId);
    if (!name || !id) return null;
    const path = nonBlank(skill.path);
    const source = nonBlank(skill.source);
    const description = nonBlank(skill.description);
    return {
        key: path ? `skill:${path}` : `skill:${source ?? 'unknown'}:${name}`,
        kind: 'skill',
        title: name,
        resource: {
            kind: 'skill',
            sessionId: id,
            name,
            ...(source ? { source } : null),
            ...(path ? { path } : null),
            ...(description ? { description } : null),
        },
    };
}

export function isSessionSkillDetailsResource(value: unknown): value is SessionSkillDetailsResource {
    if (!value || typeof value !== 'object') return false;
    const maybe = value as Record<string, unknown>;
    if (maybe.kind !== 'skill') return false;
    if (!nonBlank(maybe.sessionId) || !nonBlank(maybe.name)) return false;
    for (const key of ['source', 'path', 'description'] as const) {
        if (maybe[key] !== undefined && typeof maybe[key] !== 'string') return false;
    }
    return true;
}
