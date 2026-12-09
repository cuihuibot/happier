import * as React from 'react';
import { Platform, Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { IconAction } from '@/components/ui/buttons/IconAction';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import { FlashList } from '@/components/ui/lists/flashListCompat/FlashListCompat';
import { Text, TextInput } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useOpenSessionTarget } from '@/components/sessions/panes/open/useOpenSessionTarget';
import { t } from '@/text';

import type { SkillRegistryEntryV1 } from '@happier-dev/protocol';
import { Modal } from '@/modal';

import {
    buildRegistryOnlyEntries,
    buildSkillListRows,
    skillRegistryBadge,
    skillSourceGroupLabel,
    type SkillListRow,
    type SkillRegistryBadgeTone,
} from './sessionSkillListModel';
import { findRegistryEntry, updateAllSkillsFromRegistry, useSessionSkillRegistry } from './sessionSkillRegistryStore';
import { useSessionSkillCatalog } from './useSessionSkillCatalog';

type ViewRow =
    | SkillListRow
    | Readonly<{ kind: 'registryHeader'; key: string; count: number }>
    | Readonly<{ kind: 'registry'; key: string; entry: SkillRegistryEntryV1 }>;

const ROW_ESTIMATE_PX = 52;

const styles = StyleSheet.create((theme) => ({
    container: { flex: 1, minHeight: 0, minWidth: 0 },
    toolbar: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderBottomWidth: Platform.select({ ios: 0.33, default: 1 }),
        borderBottomColor: theme.colors.border.default,
    },
    search: {
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        backgroundColor: theme.colors.input.background,
        borderRadius: 8,
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
    },
    searchInput: { flex: 1, fontSize: 14, ...Typography.default() },
    notice: {
        paddingHorizontal: 12,
        paddingVertical: 6,
        fontSize: 12,
        color: theme.colors.state.warning.foreground,
        ...Typography.default(),
    },
    header: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        paddingHorizontal: 12,
        paddingTop: 12,
        paddingBottom: 4,
    },
    headerText: {
        fontSize: 11,
        letterSpacing: 0.4,
        textTransform: 'uppercase',
        color: theme.colors.text.tertiary,
        ...Typography.default('semiBold'),
    },
    row: { paddingHorizontal: 12, paddingVertical: 8, gap: 2 },
    rowPressed: { backgroundColor: theme.colors.surface.pressed },
    rowName: { flexShrink: 1, fontSize: 14, color: theme.colors.text.primary, ...Typography.mono() },
    rowTitle: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    badge: { paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4, borderWidth: 1 },
    badgeText: { fontSize: 11, ...Typography.default('semiBold') },
    banner: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        marginHorizontal: 12,
        marginTop: 10,
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.inset,
    },
    bannerText: { flex: 1, fontSize: 13, color: theme.colors.text.primary, ...Typography.default() },
    bannerAction: { fontSize: 13, color: theme.colors.text.link, ...Typography.default('semiBold') },
    rowDescription: { fontSize: 12, color: theme.colors.text.secondary, ...Typography.default() },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 10 },
    centerText: { fontSize: 13, textAlign: 'center', color: theme.colors.text.secondary, ...Typography.default() },
    retry: { fontSize: 13, color: theme.colors.text.link, ...Typography.default('semiBold') },
}));

function busyLabel(busy: string | undefined): string | null {
    if (busy === 'installing') return t('session.rightPanel.skills.registry.badges.installing');
    if (busy === 'submitting') return t('session.rightPanel.skills.registry.badges.submitting');
    return null;
}

/**
 * The skills the session's agent has loaded, by origin, for review. Pressing one opens its
 * definition. When the session's machine has a skill registry, rows also show each skill's version
 * and registry status, and skills published but not loaded are listed after the loaded ones.
 */
export const SessionRightPanelSkillsView = React.memo((props: Readonly<{ sessionId: string; scopeId: string }>) => {
    const { theme } = useUnistyles();
    const catalog = useSessionSkillCatalog(props.sessionId);
    const openTarget = useOpenSessionTarget({ sessionId: props.sessionId, scopeId: props.scopeId });
    const [query, setQuery] = React.useState('');
    const registry = useSessionSkillRegistry(props.sessionId);
    const [updatingAll, setUpdatingAll] = React.useState(false);
    const rows = React.useMemo<ReadonlyArray<ViewRow>>(() => {
        const catalogRows = buildSkillListRows(catalog.skills, query);
        if (registry.status !== 'ready') return catalogRows;
        const loaded = new Set(catalog.skills.map((skill) => skill.name));
        const extra = buildRegistryOnlyEntries(registry.entries, loaded, query);
        if (extra.length === 0) return catalogRows;
        return [
            ...catalogRows,
            { kind: 'registryHeader', key: 'header:registry', count: extra.length },
            ...extra.map((entry) => ({ kind: 'registry' as const, key: `registry:${entry.name}`, entry })),
        ];
    }, [catalog.skills, query, registry.entries, registry.status]);
    const updatable = registry.status === 'ready'
        ? registry.entries.filter((entry) => entry.state === 'update_available')
        : [];

    const badgeColors = React.useCallback((tone: SkillRegistryBadgeTone) => {
        if (tone === 'accent') return { borderColor: theme.colors.text.link, color: theme.colors.text.link };
        if (tone === 'warning') return { borderColor: theme.colors.state.warning.foreground, color: theme.colors.state.warning.foreground };
        return { borderColor: theme.colors.border.default, color: theme.colors.text.tertiary };
    }, [theme]);

    const renderBadge = React.useCallback((entry: SkillRegistryEntryV1 | undefined, loadedInSession: boolean, name: string) => {
        const badge = skillRegistryBadge(entry, { loadedInSession });
        if (!badge) return null;
        const colors = badgeColors(badge.tone);
        return (
            <View style={[styles.badge, { borderColor: colors.borderColor }]} testID={`session-skills-badge:${name}`}>
                <Text style={[styles.badgeText, { color: colors.color }]}>{busyLabel(registry.busy[name]) ?? badge.label}</Text>
            </View>
        );
    }, [badgeColors, registry.busy]);

    const onUpdateAll = React.useCallback(async () => {
        setUpdatingAll(true);
        try {
            const results = await updateAllSkillsFromRegistry(props.sessionId);
            const failed = results.filter((item) => !item.result.ok).map((item) => item.name);
            if (failed.length > 0) {
                Modal.alert(
                    t('session.rightPanel.skills.registry.updateFailedTitle'),
                    t('session.rightPanel.skills.registry.updateAllFailed', { names: failed.join(', ') }),
                );
            }
        } finally {
            setUpdatingAll(false);
        }
    }, [props.sessionId]);

    const refreshAll = React.useCallback(() => {
        catalog.refresh();
        registry.refresh();
    }, [catalog.refresh, registry.refresh]);

    const renderItem = React.useCallback(({ item }: { item: ViewRow }) => {
        if (item.kind === 'registryHeader') {
            return (
                <View style={styles.header}>
                    <Text style={styles.headerText}>{t('session.rightPanel.skills.registry.groupTitle')}</Text>
                    <Text style={styles.headerText}>{item.count}</Text>
                </View>
            );
        }
        if (item.kind === 'registry') {
            const { entry } = item;
            return (
                <Pressable
                    testID={`session-skills-registry-row:${entry.name}`}
                    accessibilityRole="button"
                    accessibilityLabel={entry.name}
                    onPress={() => openTarget({
                        kind: 'skill',
                        skill: {
                            name: entry.name,
                            source: 'registry',
                            ...(entry.description ? { description: entry.description } : null),
                        },
                    })}
                    style={({ pressed }) => [styles.row, pressed ? styles.rowPressed : null]}
                >
                    <View style={styles.rowTitle}>
                        <Text style={styles.rowName} numberOfLines={1}>{entry.name}</Text>
                        {renderBadge(entry, false, entry.name)}
                    </View>
                    {entry.description ? (
                        <Text style={styles.rowDescription} numberOfLines={2}>{entry.description}</Text>
                    ) : null}
                </Pressable>
            );
        }
        if (item.kind === 'header') {
            return (
                <View style={styles.header}>
                    <Text style={styles.headerText}>{skillSourceGroupLabel(item.group)}</Text>
                    <Text style={styles.headerText}>{item.count}</Text>
                </View>
            );
        }
        const { skill } = item;
        return (
            <Pressable
                testID={`session-skills-row:${skill.name}`}
                accessibilityRole="button"
                accessibilityLabel={skill.displayName ?? skill.name}
                onPress={() => openTarget({
                    kind: 'skill',
                    skill: {
                        name: skill.name,
                        ...(skill.source ? { source: skill.source } : null),
                        ...(skill.path ? { path: skill.path } : null),
                        ...(skill.description ? { description: skill.description } : null),
                    },
                })}
                style={({ pressed }) => [styles.row, pressed ? styles.rowPressed : null]}
            >
                <View style={styles.rowTitle}>
                    <Text style={styles.rowName} numberOfLines={1}>{skill.displayName ?? skill.name}</Text>
                    {renderBadge(findRegistryEntry(registry.entries, skill.name), true, skill.name)}
                </View>
                {skill.description ? (
                    <Text style={styles.rowDescription} numberOfLines={2}>{skill.description}</Text>
                ) : null}
            </Pressable>
        );
    }, [openTarget, registry.entries, renderBadge]);

    const body = (() => {
        if (catalog.status === 'loading') {
            return (
                <View style={styles.center} testID="session-skills-loading">
                    <ActivitySpinner size="small" color={theme.colors.text.secondary} />
                    <Text style={styles.centerText}>{t('session.rightPanel.skills.loading')}</Text>
                </View>
            );
        }
        if (catalog.status === 'error') {
            return (
                <View style={styles.center} testID="session-skills-error">
                    <Text style={styles.centerText}>{t('session.rightPanel.skills.loadFailed')}</Text>
                    <Pressable accessibilityRole="button" onPress={catalog.refresh}>
                        <Text style={styles.retry}>{t('session.rightPanel.skills.retry')}</Text>
                    </Pressable>
                </View>
            );
        }
        if (catalog.status === 'unsupported') {
            return (
                <View style={styles.center} testID="session-skills-unsupported">
                    <Text style={styles.centerText}>{t('session.rightPanel.skills.unsupported')}</Text>
                </View>
            );
        }
        if (rows.length === 0) {
            return (
                <View style={styles.center} testID="session-skills-empty">
                    <Text style={styles.centerText}>
                        {query.trim() ? t('session.rightPanel.skills.noMatches') : t('session.rightPanel.skills.empty')}
                    </Text>
                </View>
            );
        }
        return (
            <FlashList
                data={rows as ViewRow[]}
                keyExtractor={(row: ViewRow) => row.key}
                extraData={registry}
                renderItem={renderItem}
                estimatedItemSize={ROW_ESTIMATE_PX}
            />
        );
    })();

    return (
        <View style={styles.container} testID="session-skills-view">
            <View style={styles.toolbar}>
                <View style={styles.search}>
                    <Icon name="magnifying-glass" size={14} color={theme.colors.text.secondary} style={{ marginRight: 6 }} />
                    <TextInput
                        testID="session-skills-search"
                        value={query}
                        onChangeText={setQuery}
                        placeholder={t('session.rightPanel.skills.searchPlaceholder')}
                        placeholderTextColor={theme.colors.input.placeholder}
                        style={styles.searchInput}
                        autoCapitalize="none"
                        autoCorrect={false}
                    />
                </View>
                <IconAction
                    testID="session-skills-refresh"
                    accessibilityLabel={t('session.rightPanel.skills.refresh')}
                    onPress={refreshAll}
                    disabled={catalog.refreshing || registry.refreshing}
                >
                    {(catalog.refreshing || registry.refreshing) && catalog.status !== 'loading'
                        ? <ActivitySpinner size="small" color={theme.colors.text.secondary} />
                        : <Icon name="arrow-clockwise" size={16} color={theme.colors.text.secondary} />}
                </IconAction>
            </View>
            {updatable.length > 0 ? (
                <View style={styles.banner} testID="session-skills-updates-banner">
                    <Icon name="arrow-circle-down" size={16} color={theme.colors.text.link} />
                    <Text style={styles.bannerText}>
                        {t('session.rightPanel.skills.registry.updatesAvailable', { count: updatable.length })}
                    </Text>
                    {updatingAll ? (
                        <ActivitySpinner size="small" color={theme.colors.text.secondary} />
                    ) : (
                        <Pressable accessibilityRole="button" testID="session-skills-update-all" onPress={onUpdateAll}>
                            <Text style={styles.bannerAction}>{t('session.rightPanel.skills.registry.updateAll')}</Text>
                        </Pressable>
                    )}
                </View>
            ) : null}
            {registry.status === 'error' ? (
                <Text style={styles.notice} testID="session-skills-registry-error">
                    {t('session.rightPanel.skills.registry.unavailable')}
                </Text>
            ) : null}
            {catalog.refreshFailed ? (
                <Text style={styles.notice} testID="session-skills-stale">
                    {t('session.rightPanel.skills.staleAfterRefreshFailure')}
                </Text>
            ) : null}
            {body}
        </View>
    );
});
