import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { SkillRegistryEntryV1 } from '@happier-dev/protocol';

import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { t } from '@/text';
import { openExternalUrl } from '@/utils/url/openExternalUrl';

import {
    findRegistryEntry,
    installSkillFromRegistry,
    submitSkillForReview,
    useSessionSkillRegistry,
    type SkillRegistryActionResult,
} from './sessionSkillRegistryStore';

const styles = StyleSheet.create((theme) => ({
    panel: {
        marginTop: 6,
        padding: 10,
        gap: 6,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.inset,
    },
    row: { flexDirection: 'row', gap: 6, alignItems: 'flex-start' },
    label: { fontSize: 12, color: theme.colors.text.tertiary, ...Typography.default('semiBold') },
    value: { flex: 1, fontSize: 12, color: theme.colors.text.secondary, ...Typography.mono() },
    state: { fontSize: 13, color: theme.colors.text.primary, ...Typography.default() },
    notes: { fontSize: 12, color: theme.colors.text.secondary, ...Typography.default() },
    link: { fontSize: 12, color: theme.colors.text.link, ...Typography.default('semiBold') },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
    button: {
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
    },
    primaryButton: { backgroundColor: theme.colors.text.link, borderColor: theme.colors.text.link },
    buttonText: { fontSize: 12, color: theme.colors.text.primary, ...Typography.default('semiBold') },
    primaryButtonText: { color: theme.colors.surface.base },
}));

function stateMessage(entry: SkillRegistryEntryV1, loadedInSession: boolean): string {
    if (entry.pullRequest?.state === 'open') return t('session.rightPanel.skills.registry.state.inReview');
    switch (entry.state) {
        case 'up_to_date':
            return loadedInSession
                ? t('session.rightPanel.skills.registry.state.upToDate')
                : t('session.rightPanel.skills.registry.state.installedNextSession');
        case 'update_available': return t('session.rightPanel.skills.registry.state.updateAvailable');
        case 'modified': return t('session.rightPanel.skills.registry.state.modified');
        case 'unmanaged': return t('session.rightPanel.skills.registry.state.unmanaged');
        case 'not_installed': return t('session.rightPanel.skills.registry.state.notInstalled');
        default: return '';
    }
}

function errorMessage(result: Extract<SkillRegistryActionResult, { ok: false }>): string {
    switch (result.errorCode) {
        case 'local_changes': return t('session.rightPanel.skills.registry.errors.localChanges');
        case 'integrity_failed': return t('session.rightPanel.skills.registry.errors.integrity');
        case 'no_local_changes': return t('session.rightPanel.skills.registry.errors.noChanges');
        default: return result.error ?? result.errorCode;
    }
}

function changedFiles(entry: SkillRegistryEntryV1): string | null {
    const changes = entry.localChanges;
    if (!changes) return null;
    const parts = [
        ...changes.edited.map((path) => `~ ${path}`),
        ...changes.added.map((path) => `+ ${path}`),
        ...changes.deleted.map((path) => `- ${path}`),
    ];
    return parts.length > 0 ? parts.join('\n') : null;
}

/**
 * Registry version and actions for one skill on the session's machine: install, update, replace
 * local edits, or submit local edits as a pull request for the domain's reviewer.
 */
export const SessionSkillRegistryPanel = React.memo((props: Readonly<{
    sessionId: string;
    name: string;
    loadedInSession: boolean;
}>) => {
    const { theme } = useUnistyles();
    const registry = useSessionSkillRegistry(props.sessionId);
    const entry = findRegistryEntry(registry.entries, props.name);
    const busy = registry.busy[props.name];

    const report = React.useCallback((title: string, result: SkillRegistryActionResult, success: string) => {
        if (result.ok) Modal.alert(title, success);
        else Modal.alert(title, errorMessage(result));
    }, []);

    const onInstall = React.useCallback(async (overwriteLocalChanges: boolean) => {
        if (overwriteLocalChanges) {
            const confirmed = await Modal.confirm(
                t('session.rightPanel.skills.registry.replaceConfirmTitle'),
                t('session.rightPanel.skills.registry.replaceConfirmMessage'),
                { confirmText: t('session.rightPanel.skills.registry.actions.replace'), destructive: true },
            );
            if (!confirmed) return;
        }
        const result = await installSkillFromRegistry(props.sessionId, props.name, { overwriteLocalChanges });
        report(
            t('session.rightPanel.skills.registry.installedTitle'),
            result,
            result.ok ? t('session.rightPanel.skills.registry.installedMessage', { name: props.name, version: result.version }) : '',
        );
    }, [props.name, props.sessionId, report]);

    const onSubmit = React.useCallback(async () => {
        const summary = await Modal.prompt(
            t('session.rightPanel.skills.registry.submitTitle'),
            t('session.rightPanel.skills.registry.submitMessage'),
            {
                placeholder: t('session.rightPanel.skills.registry.submitPlaceholder'),
                confirmText: t('session.rightPanel.skills.registry.actions.submit'),
            },
        );
        if (!summary || !summary.trim()) return;
        const result = await submitSkillForReview(props.sessionId, props.name, summary.trim());
        report(
            t('session.rightPanel.skills.registry.submittedTitle'),
            result,
            result.ok ? t('session.rightPanel.skills.registry.submittedMessage', { version: result.version }) : '',
        );
    }, [props.name, props.sessionId, report]);

    if (registry.status !== 'ready' || !entry || entry.state === 'local_only') return null;

    const files = changedFiles(entry);
    const hasLocalEdits = entry.state === 'modified' || entry.state === 'unmanaged';
    const inReview = entry.pullRequest?.state === 'open';
    const showNotes = entry.releaseNotes && (entry.state === 'update_available' || entry.state === 'not_installed');

    const button = (label: string, onPress: () => void, testID: string, primary = false) => (
        <Pressable
            key={testID}
            testID={testID}
            accessibilityRole="button"
            disabled={Boolean(busy)}
            onPress={onPress}
            style={[styles.button, primary ? styles.primaryButton : null, busy ? { opacity: 0.5 } : null]}
        >
            <Text style={[styles.buttonText, primary ? styles.primaryButtonText : null]}>{label}</Text>
        </Pressable>
    );

    const actions: React.ReactNode[] = [];
    if (entry.state === 'not_installed') {
        actions.push(button(t('session.rightPanel.skills.registry.actions.install'), () => void onInstall(false), 'skill-registry-install', true));
    }
    if (entry.state === 'update_available') {
        actions.push(button(
            t('session.rightPanel.skills.registry.actions.update', { version: entry.latestVersion ?? '' }),
            () => void onInstall(false),
            'skill-registry-update',
            true,
        ));
    }
    if (hasLocalEdits && !inReview && registry.registry?.canSubmit !== false) {
        actions.push(button(t('session.rightPanel.skills.registry.actions.submit'), () => void onSubmit(), 'skill-registry-submit', true));
    }
    if (hasLocalEdits) {
        actions.push(button(t('session.rightPanel.skills.registry.actions.replace'), () => void onInstall(true), 'skill-registry-replace'));
    }

    return (
        <View style={styles.panel} testID="skill-registry-panel">
            <View style={styles.row}>
                <Text style={styles.label}>{t('session.rightPanel.skills.registry.versionLabel')}</Text>
                <Text style={styles.value} testID="skill-registry-version">
                    {entry.installedVersion ? `v${entry.installedVersion}` : '—'}
                    {entry.latestVersion && entry.latestVersion !== entry.installedVersion
                        ? `  →  v${entry.latestVersion}`
                        : ''}
                </Text>
            </View>
            {registry.registry ? (
                <View style={styles.row}>
                    <Text style={styles.label}>{t('session.rightPanel.skills.registry.registryLabel')}</Text>
                    <Text style={styles.value}>
                        {registry.registry.source}{entry.domain ? ` · ${entry.domain}` : ''}
                    </Text>
                </View>
            ) : null}
            <Text style={styles.state} testID="skill-registry-state">{stateMessage(entry, props.loadedInSession)}</Text>
            {showNotes ? (
                <Text style={styles.notes} selectable>
                    {t('session.rightPanel.skills.registry.releaseNotes', { version: entry.latestVersion ?? '' })}
                    {'\n'}{entry.releaseNotes}
                </Text>
            ) : null}
            {files ? <Text style={styles.value} selectable testID="skill-registry-changes">{files}</Text> : null}
            {entry.pullRequest ? (
                <Pressable accessibilityRole="link" onPress={() => void openExternalUrl(entry.pullRequest!.url)}>
                    <Text style={styles.link} testID="skill-registry-pr">
                        {t('session.rightPanel.skills.registry.pullRequest', {
                            number: entry.pullRequest.number,
                            version: entry.pullRequest.version ?? '',
                        })}
                    </Text>
                </Pressable>
            ) : null}
            {busy ? (
                <View style={styles.actions}>
                    <ActivitySpinner size="small" color={theme.colors.text.secondary} />
                    <Text style={styles.notes}>
                        {busy === 'installing'
                            ? t('session.rightPanel.skills.registry.badges.installing')
                            : t('session.rightPanel.skills.registry.badges.submitting')}
                    </Text>
                </View>
            ) : actions.length > 0 ? (
                <View style={styles.actions}>{actions}</View>
            ) : null}
        </View>
    );
});
