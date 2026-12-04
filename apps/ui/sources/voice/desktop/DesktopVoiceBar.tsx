import { Image } from 'expo-image';
import * as React from 'react';
import { Platform, Pressable, View, type GestureResponderEvent, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { PrimaryCircleIconButton } from '@/components/ui/buttons/PrimaryCircleIconButton';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { VoiceBars } from '@/components/ui/status/VoiceBars';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import type { DesktopVoiceBarAction } from './desktopVoiceBarActions';
import { DesktopVoiceBarChatPanel } from './DesktopVoiceBarChatPanel';
import { DesktopVoiceBarInboxPanel } from './DesktopVoiceBarInboxPanel';
import { DesktopVoiceBarNotificationCard } from './DesktopVoiceBarNotificationCard';
import {
  DESKTOP_VOICE_BAR_WINDOW,
  type DesktopVoiceBarModel,
  type DesktopVoiceBarStatus,
  type DesktopVoiceBarTone,
} from './desktopVoiceBarModel';
import { desktopVoiceBarNoDragProps } from './desktopVoiceBarNoDrag';

// The shared drag hook only starts a window drag on the overlay's hit region, as with the pet.
const dragRegionProps = {
  dataSet: { tauriDragRegion: 'true', avatarOverlayHitRegion: 'true' },
  'data-tauri-drag-region': 'true',
  'data-avatar-overlay-hit-region': 'true',
} as const;

const PANEL_GAP = 8;
const VOICE_GLYPH_STYLE = { width: 22, height: 22 } as const;
const NOTIFICATION_PULSE_MS = 2_400;

/** True for a short while after the unread count goes up, so a new notification is noticed without opening. */
function useNewNotificationPulse(unreadCount: number): boolean {
  const previous = React.useRef(unreadCount);
  const [pulsing, setPulsing] = React.useState(false);
  React.useEffect(() => {
    const increased = unreadCount > previous.current;
    previous.current = unreadCount;
    if (!increased) return undefined;
    setPulsing(true);
    const timer = setTimeout(() => setPulsing(false), NOTIFICATION_PULSE_MS);
    return () => clearTimeout(timer);
  }, [unreadCount]);
  return pulsing;
}

/** The voice panel's status labels. */
function statusLabel(status: DesktopVoiceBarStatus): string {
  switch (status) {
    case 'connecting':
      return t('voiceAssistant.connecting');
    case 'active':
      return t('voiceAssistant.active');
    case 'listening':
      return t('voiceAssistant.listening');
    case 'transcribing':
      return t('voiceAssistant.transcribing');
    case 'thinking':
      return t('voiceAssistant.waitingForReply');
    case 'speaking':
      return t('voiceAssistant.speaking');
    case 'error':
      return t('voiceAssistant.connectionError');
    default:
      return t('voiceAssistant.label');
  }
}

type PointerHandlers = Readonly<{
  onPointerDown?: (event: unknown) => void;
  onMouseDown?: (event: unknown) => void;
  onTouchStart?: (event: unknown) => void;
}>;

/**
 * The floating voice bar: the voice panel's status and controls, a chat box, and the session that needs you.
 * Drag the bar to move it and click it to open Happier.
 */
export function DesktopVoiceBar(props: Readonly<{
  model: DesktopVoiceBarModel;
  onAction: (action: DesktopVoiceBarAction) => void;
  onOpen: () => void;
  onOpenSession: (sessionId: string) => void;
  dragTargetRef?: React.Ref<View>;
  pointerHandlers?: PointerHandlers;
  shouldSuppressPress?: () => boolean;
}>): React.ReactElement {
  const { theme } = useUnistyles();
  const { model, onAction, onOpen, shouldSuppressPress } = props;
  useWebDomDragBinding('desktop-voice-bar', props.pointerHandlers);
  const reportedPanelHeight = React.useRef(0);

  const dotColor = toneColor(theme, model.tone);
  const buttonTint = theme.colors.button?.primary?.tint ?? theme.colors.text.primary;
  const chatOpen = model.panel?.kind === 'chat';
  const notifications = model.notifications;
  const inboxOpen = model.panel?.kind === 'inbox' || model.panel?.kind === 'notification';
  const bellPulsing = useNewNotificationPulse(notifications.unreadCount);
  const secondaryLine = model.line ?? model.shortcutLabel;

  const handleOpen = React.useCallback((event?: GestureResponderEvent) => {
    if (shouldSuppressPress?.()) {
      event?.preventDefault?.();
      return;
    }
    onOpen();
  }, [onOpen, shouldSuppressPress]);
  const handlePanelLayout = React.useCallback((event: LayoutChangeEvent) => {
    const height = Math.ceil(event.nativeEvent.layout.height);
    if (Math.abs(height - reportedPanelHeight.current) <= 1) return;
    reportedPanelHeight.current = height;
    onAction({ kind: 'panelHeight', height });
  }, [onAction]);
  const webPointerHandlers = Platform.OS === 'web' && props.pointerHandlers ? props.pointerHandlers : {};

  const bar = (
    <Pressable
      {...dragRegionProps}
      {...webPointerHandlers}
      ref={props.dragTargetRef}
      testID="desktop-voice-bar"
      accessibilityRole="button"
      accessibilityLabel={t('common.open')}
      onPress={handleOpen}
      style={[styles.bar, { backgroundColor: theme.colors.surface.base, borderColor: theme.colors.border.default }]}
    >
      <View style={styles.statusLeft}>
        <View style={[styles.micBadge, { backgroundColor: theme.colors.surface.inset, borderColor: theme.colors.border.default }]}>
          <StatusDot color={dotColor} isPulsing={model.pulsing} size={7} style={styles.dot as any} />
          <Icon name={model.listening ? 'microphone' : 'microphone-slash'} size={14} color={theme.colors.text.primary} style={styles.micIcon as any} />
        </View>
        <View style={styles.statusTextCol}>
          <Text style={[styles.statusText, { color: theme.colors.text.primary }]} numberOfLines={1}>
            {statusLabel(model.status)}
          </Text>
          {secondaryLine ? (
            <Text style={[styles.secondaryText, { color: theme.colors.text.secondary }]} numberOfLines={1}>
              {secondaryLine}
            </Text>
          ) : null}
        </View>
      </View>

      <View style={styles.statusRight}>
        {model.speaking ? <VoiceBars isActive color={theme.colors.text.secondary} size="small" /> : null}
        {model.canDiscard ? (
          <IconAction testID="desktop-voice-bar-discard" icon="x-circle" label={t('voiceSurface.a11y.discardRecording')} onPress={() => onAction({ kind: 'discard' })} />
        ) : null}
        {model.canEndVoice ? (
          <IconAction testID="desktop-voice-bar-end" icon="stop-circle" label={t('voiceAssistant.tapToEnd')} onPress={() => onAction({ kind: 'endVoice' })} />
        ) : null}
        {model.canCancelTurn ? (
          <IconAction testID="desktop-voice-bar-cancel-turn" icon="x-circle" label={t('voiceSurface.a11y.cancelTurn')} onPress={() => onAction({ kind: 'cancelTurn' })} />
        ) : null}
        {notifications.items.length > 0 ? (
          <IconAction
            testID="desktop-voice-bar-notifications"
            icon="bell"
            label={t('voiceAssistant.notificationsTitle')}
            expanded={inboxOpen}
            count={notifications.unreadCount}
            pulsing={bellPulsing}
            onPress={() => onAction({ kind: 'setInboxOpen', open: !inboxOpen })}
          />
        ) : null}
        {model.chatAvailable ? (
          <IconAction
            testID="desktop-voice-bar-chat"
            icon="chat-circle-dots"
            label={t('voiceAssistant.chatPlaceholder')}
            active={chatOpen}
            onPress={() => onAction({ kind: 'setChatOpen', open: !chatOpen })}
          />
        ) : null}
        <View {...desktopVoiceBarNoDragProps}>
          <PrimaryCircleIconButton
            testID="desktop-voice-bar-primary"
            onPress={() => onAction({ kind: 'primary' })}
            active
            accessibilityLabel={model.primaryAction === 'send_recording'
              ? t('voiceSurface.a11y.sendRecording')
              : model.primaryAction === 'stop' ? t('voiceAssistant.tapToEnd') : t('voiceAssistant.label')}
          >
            {model.primaryAction === 'send_recording' ? (
              <Icon name="paper-plane-tilt" size={20} color={buttonTint} />
            ) : model.primaryAction === 'stop' ? (
              <Icon name="stop-circle" size={20} color={buttonTint} />
            ) : (
              // expo-image does not take unistyles styles, so size it inline like the voice panel does.
              <Image source={require('@/assets/images/icon-voice-white.png')} style={VOICE_GLYPH_STYLE} tintColor={buttonTint} />
            )}
          </PrimaryCircleIconButton>
        </View>
      </View>
    </Pressable>
  );

  const panel = model.panel ? (
    <View {...desktopVoiceBarNoDragProps} onLayout={handlePanelLayout}>
      {model.panel.kind === 'chat' ? (
        <DesktopVoiceBarChatPanel panel={model.panel} onAction={onAction} />
      ) : model.panel.kind === 'inbox' ? (
        <DesktopVoiceBarInboxPanel items={model.panel.items} onAction={onAction} />
      ) : (
        <DesktopVoiceBarNotificationCard
          notification={model.panel.notification}
          position={model.panel.position}
          total={model.panel.total}
          onAction={onAction}
          onOpenSession={props.onOpenSession}
        />
      )}
    </View>
  ) : null;

  return (
    <View style={[styles.root, model.panelSide === 'above' ? styles.rootAbove : styles.rootBelow]}>
      {model.panelSide === 'above' ? panel : null}
      {bar}
      {model.panelSide === 'below' ? panel : null}
    </View>
  );
}

function toneColor(theme: ReturnType<typeof useUnistyles>['theme'], tone: DesktopVoiceBarTone): string {
  switch (tone) {
    case 'connected':
      return theme.colors.status.connected;
    case 'connecting':
      return theme.colors.status.connecting;
    case 'error':
      return theme.colors.status.error;
    default:
      return theme.colors.status.default;
  }
}

function IconAction(props: Readonly<{
  testID: string;
  icon: IconName;
  label: string;
  active?: boolean;
  /** For buttons that open a panel; shown highlighted while it is open. */
  expanded?: boolean;
  /** Unread count shown on the button; hidden at zero. */
  count?: number;
  pulsing?: boolean;
  onPress: () => void;
}>): React.ReactElement {
  const { theme } = useUnistyles();
  const highlighted = props.active === true || props.expanded === true;
  return (
    <Pressable
      {...desktopVoiceBarNoDragProps}
      testID={props.testID}
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={props.expanded !== undefined
        ? { expanded: props.expanded }
        : props.active === undefined ? undefined : { selected: props.active }}
      onPress={(event) => {
        event?.stopPropagation?.();
        props.onPress();
      }}
      style={({ pressed }) => [
        styles.iconAction,
        highlighted ? { backgroundColor: theme.colors.surface.inset } : null,
        props.pulsing ? { backgroundColor: theme.colors.surface.inset, borderColor: theme.colors.status.error, borderWidth: 2 } : null,
        { opacity: pressed ? 0.72 : 1 },
      ]}
    >
      <Icon name={props.icon} size={16} color={highlighted ? theme.colors.text.primary : theme.colors.text.secondary} />
      {props.count ? (
        <View style={[styles.badge, { backgroundColor: theme.colors.status.error, borderColor: theme.colors.surface.base }]}>
          <Text testID={`${props.testID}-count`} style={[styles.badgeText, { color: theme.colors.surface.base }]}>
            {props.count > 99 ? '99+' : String(props.count)}
          </Text>
        </View>
      ) : null}
    </Pressable>
  );
}

/** react-native-web drops pointer props on some primitives, so bind the drag start on the DOM node too. */
function useWebDomDragBinding(testID: string, handlers: PointerHandlers | undefined): void {
  React.useEffect(() => {
    if (Platform.OS !== 'web' || !handlers) return undefined;
    const element = globalThis.document?.querySelector?.(`[data-testid="${testID}"]`);
    if (!element?.addEventListener) return undefined;
    const bindings = [
      ['pointerdown', handlers.onPointerDown],
      ['mousedown', handlers.onMouseDown],
      ['touchstart', handlers.onTouchStart],
    ] as const;
    for (const [type, handler] of bindings) if (handler) element.addEventListener(type, handler as EventListener);
    return () => {
      for (const [type, handler] of bindings) if (handler) element.removeEventListener(type, handler as EventListener);
    };
  }, [handlers, testID]);
}

const styles = StyleSheet.create({
  root: {
    width: '100%',
    height: '100%',
    gap: PANEL_GAP,
  },
  rootAbove: {
    justifyContent: 'flex-end',
  },
  rootBelow: {
    justifyContent: 'flex-start',
  },
  bar: {
    width: DESKTOP_VOICE_BAR_WINDOW.width,
    height: DESKTOP_VOICE_BAR_WINDOW.height,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    overflow: 'hidden',
  },
  statusLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
    paddingRight: 10,
  },
  micBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    height: 28,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  dot: {
    marginRight: 6,
  },
  micIcon: {
    marginRight: 2,
  },
  statusTextCol: {
    flexShrink: 1,
    marginLeft: 10,
  },
  statusText: {
    fontSize: 14,
    lineHeight: 16,
    flexShrink: 1,
  },
  secondaryText: {
    ...Typography.default(),
    fontSize: 12,
    lineHeight: 14,
    marginTop: 2,
  },
  statusRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  iconAction: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badge: {
    position: 'absolute',
    top: -2,
    right: -4,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: 1.5,
    paddingHorizontal: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    ...Typography.default('semiBold'),
    fontSize: 9,
    lineHeight: 11,
  },
});
