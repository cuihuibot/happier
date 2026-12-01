import * as React from 'react';
import { Platform, Pressable, View, type GestureResponderEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { DESKTOP_VOICE_BAR_WINDOW, type DesktopVoiceBarModel, type DesktopVoiceBarStatus } from './desktopVoiceBarModel';

const noDragProps = {
  'data-pet-no-drag': 'true',
  dataSet: { petNoDrag: 'true' },
  className: 'no-drag',
} as const;

const dragRegionProps = {
  dataSet: { tauriDragRegion: 'true' },
  'data-tauri-drag-region': 'true',
} as const;

const STATUS_DOT_COLORS: Readonly<Record<DesktopVoiceBarStatus, string>> = {
  paused: '#8E8E93',
  connecting: '#8E8E93',
  listening: '#34C759',
  transcribing: '#FF9F0A',
  thinking: '#FF9F0A',
  speaking: '#0A84FF',
};

function statusLabel(status: DesktopVoiceBarStatus): string {
  switch (status) {
    case 'connecting':
      return t('voiceAssistant.connecting');
    case 'listening':
      return t('voiceAssistant.listening');
    case 'transcribing':
      return t('voiceAssistant.transcribing');
    case 'thinking':
      return t('voiceAssistant.waitingForReply');
    case 'speaking':
      return t('voiceAssistant.speaking');
    default:
      return t('voiceAssistant.label');
  }
}

type PointerHandlers = Readonly<{
  onPointerDown?: (event: unknown) => void;
  onMouseDown?: (event: unknown) => void;
  onTouchStart?: (event: unknown) => void;
}>;

/** The floating voice pill: drag to move, click to open Happier, the button acts like the voice shortcut. */
export function DesktopVoiceBar(props: Readonly<{
  model: DesktopVoiceBarModel;
  onToggle: () => void;
  onOpen: () => void;
  dragTargetRef?: React.Ref<View>;
  pointerHandlers?: PointerHandlers;
  shouldSuppressPress?: () => boolean;
}>): React.ReactElement {
  const { theme } = useUnistyles();
  const bubble = theme.colors.desktopPetOverlay?.bubble ?? {
    background: theme.colors.surface.base,
    backgroundPressed: theme.colors.surface.pressed,
    text: theme.colors.text.primary,
    textSecondary: theme.colors.text.secondary,
    controlBackground: theme.colors.surface.base,
    controlBackgroundPressed: theme.colors.surface.pressed,
  };
  const { model, onOpen, onToggle, shouldSuppressPress } = props;
  const listening = model.status === 'listening';
  useWebDomDragBinding('desktop-voice-bar', props.pointerHandlers);

  const handleOpen = React.useCallback((event?: GestureResponderEvent) => {
    if (shouldSuppressPress?.()) {
      event?.preventDefault?.();
      return;
    }
    onOpen();
  }, [onOpen, shouldSuppressPress]);
  const handleToggle = React.useCallback((event?: GestureResponderEvent) => {
    event?.stopPropagation?.();
    onToggle();
  }, [onToggle]);
  const webPointerHandlers = Platform.OS === 'web' && props.pointerHandlers ? props.pointerHandlers : {};

  return (
    <Pressable
      {...dragRegionProps}
      {...webPointerHandlers}
      ref={props.dragTargetRef}
      testID="desktop-voice-bar"
      accessibilityRole="button"
      accessibilityLabel={t('voiceAssistant.label')}
      onPress={handleOpen}
      style={[styles.bar, { backgroundColor: bubble.background, borderColor: bubble.controlBackgroundPressed }]}
    >
      <View style={[styles.dot, { backgroundColor: STATUS_DOT_COLORS[model.status] }]} />
      <View style={styles.texts}>
        <Text style={[styles.status, { color: bubble.text }]} numberOfLines={1}>
          {statusLabel(model.status)}
        </Text>
        {model.line ? (
          <Text style={[styles.line, { color: bubble.textSecondary }]} numberOfLines={1}>
            {model.line}
          </Text>
        ) : null}
      </View>
      {model.shortcutLabel ? (
        <View style={[styles.shortcut, { borderColor: bubble.textSecondary }]}>
          <Text style={[styles.shortcutText, { color: bubble.textSecondary }]} numberOfLines={1}>
            {model.shortcutLabel}
          </Text>
        </View>
      ) : null}
      <Pressable
        {...noDragProps}
        testID="desktop-voice-bar-toggle"
        accessibilityRole="button"
        accessibilityLabel={listening ? t('voiceSurface.stop') : t('voiceSurface.start')}
        onPress={handleToggle}
        style={[styles.toggle, { backgroundColor: listening ? STATUS_DOT_COLORS.listening : bubble.controlBackgroundPressed }]}
      >
        <Icon name={listening ? 'square' : 'microphone'} size={16} color={listening ? '#FFFFFF' : bubble.text} />
      </Pressable>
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
  bar: {
    width: DESKTOP_VOICE_BAR_WINDOW.width,
    height: DESKTOP_VOICE_BAR_WINDOW.height,
    borderRadius: DESKTOP_VOICE_BAR_WINDOW.height / 2,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 18,
    paddingRight: 10,
    gap: 10,
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  texts: {
    flex: 1,
    minWidth: 0,
  },
  status: {
    fontSize: 13,
    fontWeight: '600',
  },
  line: {
    fontSize: 12,
    marginTop: 1,
  },
  shortcut: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    opacity: 0.8,
  },
  shortcutText: {
    fontSize: 11,
  },
  toggle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
