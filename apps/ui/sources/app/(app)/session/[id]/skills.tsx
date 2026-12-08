import * as React from 'react';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { SessionInvalidLinkFallback } from '@/components/sessions/shell/SessionInvalidLinkFallback';
import { SessionRightPanelSkillsView } from '@/components/sessions/panes/skills/SessionRightPanelSkillsView';
import { useCanDockSessionPane } from '@/components/sessions/panes/open/useSessionOpenLayout';
import { resolveSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { useSessionRouteServerScope } from '@/hooks/session/sessionRouteServerScope';
import { useHydrateSessionForRoute } from '@/hooks/session/useHydrateSessionForRoute';
import {
    isSessionRouteHydrationAvailable,
    isSessionRouteHydrationMissing,
} from '@/sync/domains/session/sessionRouteHydrationState';
import { t } from '@/text';

/**
 * The session's loaded skills, full screen, where the layout has no right pane. It renders the same
 * host the right pane's Skills tab does, and hands back to that tab once the layout can dock it.
 */
export default function SessionSkillsScreen() {
    const { theme } = useUnistyles();
    const router = useRouter();
    const params = useLocalSearchParams<{ id: string; serverId?: string }>();
    const routeScope = useSessionRouteServerScope(params as Record<string, unknown>);
    const sessionId = String(params.id ?? '').trim();
    const routeHydrationState = useHydrateSessionForRoute(
        sessionId,
        'SessionSkillsRoute.ensureSessionVisible',
        routeScope.hydrationOptions,
    );
    const sessionHydrated = isSessionRouteHydrationAvailable(routeHydrationState);
    const sessionMissingAfterHydration = isSessionRouteHydrationMissing(routeHydrationState);
    const scopeId = resolveSessionPaneScopeId(sessionId);
    const pane = useAppPaneScope(scopeId);

    const canDockRightPane = useCanDockSessionPane('right');
    const shouldHandBackToPane = Boolean(sessionId) && sessionHydrated && canDockRightPane;

    React.useEffect(() => {
        if (!shouldHandBackToPane) return;
        pane.openRight({ tabId: 'skills' });
        pane.setRightTab('skills');
        router.replace(routeScope.buildHref(sessionId) as never);
    }, [pane, routeScope, router, sessionId, shouldHandBackToPane]);

    const screenOptions = React.useMemo(
        () => ({ headerShown: true, headerTitle: t('session.rightPanel.tabs.skills') }),
        [],
    );

    if (shouldHandBackToPane) return null;

    return (
        <View
            testID="session-skills-screen"
            style={{ flex: 1, backgroundColor: theme.colors.background?.canvas ?? theme.colors.surface.base }}
        >
            <Stack.Screen options={screenOptions} />
            {!sessionId || sessionMissingAfterHydration ? (
                <SessionInvalidLinkFallback />
            ) : sessionHydrated ? (
                <SessionRightPanelSkillsView sessionId={sessionId} scopeId={scopeId} />
            ) : (
                <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
                    <ActivitySpinner size="small" color={theme.colors.text.secondary} />
                </View>
            )}
        </View>
    );
}
