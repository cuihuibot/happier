import * as React from 'react';
import { Platform, Pressable, ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { MarkdownView } from '@/components/markdown/MarkdownView';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { formatByteSize } from '@/utils/files/formatByteSize';

import { SessionSkillRegistryPanel } from './SessionSkillRegistryPanel';
import { resolveSkillSourceGroup, skillSourceGroupLabel } from './sessionSkillListModel';
import { useSessionSkillDefinition } from './useSessionSkillCatalog';

export type SessionSkillDetailsViewProps = Readonly<{
    sessionId: string;
    name: string;
    source?: string;
    path?: string;
    description?: string;
    testID?: string;
}>;

const styles = StyleSheet.create((theme) => ({
    container: { flex: 1, minHeight: 0, minWidth: 0 },
    meta: {
        paddingHorizontal: 16,
        paddingVertical: 12,
        gap: 6,
        borderBottomWidth: Platform.select({ ios: 0.33, default: 1 }),
        borderBottomColor: theme.colors.border.default,
    },
    name: { fontSize: 16, color: theme.colors.text.primary, ...Typography.mono('semiBold') },
    description: { fontSize: 13, color: theme.colors.text.secondary, ...Typography.default() },
    metaRow: { flexDirection: 'row', gap: 6, alignItems: 'flex-start' },
    metaLabel: { fontSize: 12, color: theme.colors.text.tertiary, ...Typography.default('semiBold') },
    metaValue: { flex: 1, fontSize: 12, color: theme.colors.text.secondary, ...Typography.mono() },
    toggleRow: { flexDirection: 'row', gap: 6, marginTop: 4 },
    toggle: {
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
    },
    toggleActive: { backgroundColor: theme.colors.surface.selected },
    toggleText: { fontSize: 12, color: theme.colors.text.secondary, ...Typography.default() },
    toggleTextActive: { color: theme.colors.text.primary },
    notice: { fontSize: 12, color: theme.colors.state.warning.foreground, ...Typography.default() },
    content: { padding: 16, gap: 12 },
    frontmatter: {
        padding: 10,
        borderRadius: 6,
        backgroundColor: theme.colors.surface.inset,
        fontSize: 12,
        color: theme.colors.text.secondary,
        ...Typography.mono(),
    },
    source: { fontSize: 12, color: theme.colors.text.primary, ...Typography.mono() },
    center: { alignItems: 'center', justifyContent: 'center', padding: 24, gap: 10 },
    centerText: { fontSize: 13, textAlign: 'center', color: theme.colors.text.secondary, ...Typography.default() },
    retry: { fontSize: 13, color: theme.colors.text.link, ...Typography.default('semiBold') },
}));

/** Splits a leading YAML frontmatter block from the markdown body so each renders as what it is. */
export function splitSkillFrontmatter(content: string): Readonly<{ frontmatter: string | null; body: string }> {
    const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(content);
    if (!match) return { frontmatter: null, body: content };
    return { frontmatter: match[1] ?? '', body: content.slice(match[0].length) };
}

function failureMessage(errorCode: string): string {
    switch (errorCode) {
        case 'skill_not_in_catalog': return t('session.rightPanel.skills.detail.notInCatalog');
        case 'skill_file_unreadable': return t('session.rightPanel.skills.detail.unreadable');
        case 'unsupported': return t('session.rightPanel.skills.detail.unsupported');
        default: return t('session.rightPanel.skills.detail.loadFailed');
    }
}

/** Read-only review of one loaded skill: where it came from, and its definition file as loaded. */
export const SessionSkillDetailsView = React.memo((props: SessionSkillDetailsViewProps) => {
    const { theme } = useUnistyles();
    const definition = useSessionSkillDefinition(props.sessionId, props.path);
    const [mode, setMode] = React.useState<'rendered' | 'source'>('rendered');
    const fromRegistryOnly = props.source === 'registry';
    const sourceLabel = fromRegistryOnly
        ? t('session.rightPanel.skills.registry.groupTitle')
        : skillSourceGroupLabel(resolveSkillSourceGroup(props.source));

    const content = (() => {
        switch (definition.status) {
            case 'none':
                return (
                    <Text style={styles.centerText} testID="session-skill-details-no-file">
                        {fromRegistryOnly
                            ? t('session.rightPanel.skills.registry.notLoadedInSession')
                            : t('session.rightPanel.skills.detail.noFile')}
                    </Text>
                );
            case 'loading':
                return (
                    <View style={styles.center} testID="session-skill-details-loading">
                        <ActivitySpinner size="small" color={theme.colors.text.secondary} />
                    </View>
                );
            case 'failed':
                return (
                    <View style={styles.center} testID="session-skill-details-failed">
                        <Text style={styles.centerText}>{failureMessage(definition.errorCode)}</Text>
                        {definition.errorCode !== 'unsupported' ? (
                            <Pressable accessibilityRole="button" onPress={definition.reload}>
                                <Text style={styles.retry}>{t('session.rightPanel.skills.retry')}</Text>
                            </Pressable>
                        ) : null}
                    </View>
                );
            case 'ready': {
                if (mode === 'source') {
                    return <Text style={styles.source} selectable testID="session-skill-details-source">{definition.content}</Text>;
                }
                const { frontmatter, body } = splitSkillFrontmatter(definition.content);
                return (
                    <View testID="session-skill-details-rendered" style={{ gap: 12 }}>
                        {frontmatter ? <Text style={styles.frontmatter} selectable>{frontmatter}</Text> : null}
                        <MarkdownView markdown={body} selectable />
                    </View>
                );
            }
        }
    })();

    return (
        <View style={styles.container} testID={props.testID ?? 'session-skill-details'}>
            <View style={styles.meta}>
                <Text style={styles.name} selectable>{props.name}</Text>
                {props.description ? <Text style={styles.description}>{props.description}</Text> : null}
                <View style={styles.metaRow}>
                    <Text style={styles.metaLabel}>{t('session.rightPanel.skills.detail.loadedFrom')}</Text>
                    <Text style={styles.metaValue}>{sourceLabel}{props.source && !fromRegistryOnly ? ` (${props.source})` : ''}</Text>
                </View>
                {props.path ? (
                    <View style={styles.metaRow}>
                        <Text style={styles.metaLabel}>{t('session.rightPanel.skills.detail.file')}</Text>
                        <Text style={styles.metaValue} selectable testID="session-skill-details-path">{props.path}</Text>
                    </View>
                ) : null}
                <SessionSkillRegistryPanel
                    sessionId={props.sessionId}
                    name={props.name}
                    loadedInSession={!fromRegistryOnly}
                />
                {definition.status === 'ready' && definition.truncated ? (
                    <Text style={styles.notice} testID="session-skill-details-truncated">
                        {t('session.rightPanel.skills.detail.truncated', {
                            shown: formatByteSize(new TextEncoder().encode(definition.content).length),
                            total: formatByteSize(definition.sizeBytes),
                        })}
                    </Text>
                ) : null}
                {definition.status === 'ready' ? (
                    <View style={styles.toggleRow}>
                        {(['rendered', 'source'] as const).map((value) => (
                            <Pressable
                                key={value}
                                testID={`session-skill-details-mode:${value}`}
                                accessibilityRole="button"
                                accessibilityState={{ selected: mode === value }}
                                onPress={() => setMode(value)}
                                style={[styles.toggle, mode === value ? styles.toggleActive : null]}
                            >
                                <Text style={[styles.toggleText, mode === value ? styles.toggleTextActive : null]}>
                                    {value === 'rendered'
                                        ? t('session.rightPanel.skills.detail.viewRendered')
                                        : t('session.rightPanel.skills.detail.viewSource')}
                                </Text>
                            </Pressable>
                        ))}
                    </View>
                ) : null}
            </View>
            <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.content}>
                {content}
            </ScrollView>
        </View>
    );
});
