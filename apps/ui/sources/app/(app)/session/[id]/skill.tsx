import * as React from 'react';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { SessionInvalidLinkFallback } from '@/components/sessions/shell/SessionInvalidLinkFallback';
import { SessionSkillDetailsView } from '@/components/sessions/panes/skills/SessionSkillDetailsView';
import { createSessionSkillDetailsTab } from '@/components/sessions/panes/skills/sessionSkillDetailsResource';
import { useCanDockSessionPane } from '@/components/sessions/panes/open/useSessionOpenLayout';
import { resolveSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { useSessionRouteServerScope } from '@/hooks/session/sessionRouteServerScope';
import { useHydrateSessionForRoute } from '@/hooks/session/useHydrateSessionForRoute';
import {
    isSessionRouteHydrationAvailable,
    isSessionRouteHydrationMissing,
} from '@/sync/domains/session/sessionRouteHydrationState';
import { t } from '@/text';

function readParam(value: string | string[] | undefined): string {
    if (typeof value === 'string') return value.trim();
    if (Array.isArray(value)) return String(value[0] ?? '').trim();
    return '';
}

/**
 * One loaded skill, full screen, where the layout has no details pane. Same view as the details tab;
 * hands back to that tab once the layout can dock it.
 */
export default function SessionSkillScreen() {
    const { theme } = useUnistyles();
    const router = useRouter();
    const params = useLocalSearchParams<{
        id: string;
        serverId?: string;
        name?: string;
        path?: string;
        source?: string;
        description?: string;
    }>();
    const routeScope = useSessionRouteServerScope(params as Record<string, unknown>);
    const sessionId = readParam(params.id);
    const tab = React.useMemo(() => createSessionSkillDetailsTab(sessionId, {
        name: readParam(params.name),
        path: readParam(params.path),
        source: readParam(params.source),
        description: readParam(params.description),
    }), [params.description, params.name, params.path, params.source, sessionId]);
    const routeHydrationState = useHydrateSessionForRoute(
        sessionId,
        'SessionSkillRoute.ensureSessionVisible',
        routeScope.hydrationOptions,
    );
    const sessionHydrated = isSessionRouteHydrationAvailable(routeHydrationState);
    const sessionMissingAfterHydration = isSessionRouteHydrationMissing(routeHydrationState);
    const pane = useAppPaneScope(resolveSessionPaneScopeId(sessionId));
    const canDockDetailsPane = useCanDockSessionPane('details');
    const shouldHandBackToPane = Boolean(tab) && sessionHydrated && canDockDetailsPane;

    React.useEffect(() => {
        if (!shouldHandBackToPane || !tab) return;
        pane.openDetailsTab(tab, { intent: 'preview' });
        router.replace(routeScope.buildHref(sessionId) as never);
    }, [pane, routeScope, router, sessionId, shouldHandBackToPane, tab]);

    const screenOptions = React.useMemo(
        () => ({ headerShown: true, headerTitle: tab?.title ?? t('session.rightPanel.skills.detail.title') }),
        [tab?.title],
    );

    if (shouldHandBackToPane) return null;

    return (
        <View
            testID="session-skill-screen"
            style={{ flex: 1, backgroundColor: theme.colors.background?.canvas ?? theme.colors.surface.base }}
        >
            <Stack.Screen options={screenOptions} />
            {!tab || sessionMissingAfterHydration ? (
                <SessionInvalidLinkFallback />
            ) : sessionHydrated ? (
                <SessionSkillDetailsView
                    sessionId={sessionId}
                    name={tab.resource.name}
                    {...(tab.resource.source ? { source: tab.resource.source } : null)}
                    {...(tab.resource.path ? { path: tab.resource.path } : null)}
                    {...(tab.resource.description ? { description: tab.resource.description } : null)}
                />
            ) : (
                <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
                    <ActivitySpinner size="small" color={theme.colors.text.secondary} />
                </View>
            )}
        </View>
    );
}
