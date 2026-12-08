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

import { buildSkillListRows, skillSourceGroupLabel, type SkillListRow } from './sessionSkillListModel';
import { useSessionSkillCatalog } from './useSessionSkillCatalog';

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
    rowName: { fontSize: 14, color: theme.colors.text.primary, ...Typography.mono() },
    rowDescription: { fontSize: 12, color: theme.colors.text.secondary, ...Typography.default() },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 10 },
    centerText: { fontSize: 13, textAlign: 'center', color: theme.colors.text.secondary, ...Typography.default() },
    retry: { fontSize: 13, color: theme.colors.text.link, ...Typography.default('semiBold') },
}));

/**
 * The skills the session's agent has loaded, by origin, for review. Pressing one opens its
 * definition read-only; nothing here changes what the agent loads.
 */
export const SessionRightPanelSkillsView = React.memo((props: Readonly<{ sessionId: string; scopeId: string }>) => {
    const { theme } = useUnistyles();
    const catalog = useSessionSkillCatalog(props.sessionId);
    const openTarget = useOpenSessionTarget({ sessionId: props.sessionId, scopeId: props.scopeId });
    const [query, setQuery] = React.useState('');
    const rows = React.useMemo(() => buildSkillListRows(catalog.skills, query), [catalog.skills, query]);

    const renderItem = React.useCallback(({ item }: { item: SkillListRow }) => {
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
                <Text style={styles.rowName} numberOfLines={1}>{skill.displayName ?? skill.name}</Text>
                {skill.description ? (
                    <Text style={styles.rowDescription} numberOfLines={2}>{skill.description}</Text>
                ) : null}
            </Pressable>
        );
    }, [openTarget]);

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
                data={rows as SkillListRow[]}
                keyExtractor={(row: SkillListRow) => row.key}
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
                    onPress={catalog.refresh}
                    disabled={catalog.refreshing}
                >
                    {catalog.refreshing && catalog.status !== 'loading'
                        ? <ActivitySpinner size="small" color={theme.colors.text.secondary} />
                        : <Icon name="arrow-clockwise" size={16} color={theme.colors.text.secondary} />}
                </IconAction>
            </View>
            {catalog.refreshFailed ? (
                <Text style={styles.notice} testID="session-skills-stale">
                    {t('session.rightPanel.skills.staleAfterRefreshFailure')}
                </Text>
            ) : null}
            {body}
        </View>
    );
});
