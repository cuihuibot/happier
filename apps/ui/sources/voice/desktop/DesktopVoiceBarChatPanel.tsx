import * as React from 'react';
import { ScrollView, View, type TextStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { PrimaryCircleIconButton } from '@/components/ui/buttons/PrimaryCircleIconButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text, TextInput } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { normalizeKeyboardKeyPressEvent } from '@/keyboard/events';
import { t } from '@/text';

import type { DesktopVoiceBarAction } from './desktopVoiceBarActions';
import type { DesktopVoiceBarPanel } from './desktopVoiceBarModel';

type ChatPanel = Extract<DesktopVoiceBarPanel, { kind: 'chat' }>;

type KeyPressEvent = Readonly<{
  nativeEvent?: Readonly<{ key?: string; code?: string; shiftKey?: boolean; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; repeat?: boolean; isComposing?: boolean }>;
  preventDefault?: () => void;
  stopPropagation?: () => void;
}>;

const webInputControlStyle = { outlineStyle: 'none', resize: 'none' } as unknown as TextStyle;

const CHAT_INPUT_MAX_LINES = 4;

let nextRequestNumber = 0;

/** Type to the voice assistant when speaking is not an option; replies appear here and are still spoken. */
export function DesktopVoiceBarChatPanel(props: Readonly<{
  panel: ChatPanel;
  onAction: (action: DesktopVoiceBarAction) => void;
}>): React.ReactElement {
  const { theme } = useUnistyles();
  const { panel, onAction } = props;
  const [draft, setDraft] = React.useState('');
  // The last sent message, kept so a failed send can put it back in the box.
  const [pending, setPending] = React.useState<Readonly<{ requestId: string; text: string }> | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const scrollRef = React.useRef<ScrollView>(null);
  const result = panel.result && panel.result.requestId === pending?.requestId ? panel.result : null;

  React.useEffect(() => {
    if (!result || !pending) return;
    if (!result.ok) {
      setDraft((current) => (current.trim() ? current : pending.text));
      setError(result.error);
    }
    setPending(null);
  }, [pending, result]);

  // A voice turn reports back only after the reply is spoken, so clear the box right away.
  const send = React.useCallback(() => {
    const text = draft.trim();
    if (!text || panel.sending) return;
    nextRequestNumber += 1;
    const requestId = `${Date.now()}-${nextRequestNumber}`;
    setPending({ requestId, text });
    setError(null);
    setDraft('');
    onAction({ kind: 'sendText', text, requestId });
  }, [draft, onAction, panel.sending]);

  const handleKeyPress = React.useCallback((event: KeyPressEvent) => {
    event.stopPropagation?.();
    const keyEvent = normalizeKeyboardKeyPressEvent({
      key: event.nativeEvent?.key ?? '',
      code: event.nativeEvent?.code,
      shiftKey: event.nativeEvent?.shiftKey,
      altKey: event.nativeEvent?.altKey,
      ctrlKey: event.nativeEvent?.ctrlKey,
      metaKey: event.nativeEvent?.metaKey,
      repeat: event.nativeEvent?.repeat,
      isComposing: event.nativeEvent?.isComposing,
    });
    if (!keyEvent || keyEvent.isComposing) return;
    if (keyEvent.key === 'Escape') {
      event.preventDefault?.();
      onAction({ kind: 'setChatOpen', open: false });
      return;
    }
    if (keyEvent.key !== 'Enter' || keyEvent.shiftKey) return;
    event.preventDefault?.();
    send();
  }, [onAction, send]);

  return (
    <View style={[styles.panel, { backgroundColor: theme.colors.surface.base, borderColor: theme.colors.border.default }]}>
      <ScrollView
        ref={scrollRef}
        style={styles.messages}
        contentContainerStyle={styles.messagesContent}
        onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: false })}
      >
        {panel.messages.length === 0 ? (
          <Text style={[styles.emptyText, { color: theme.colors.text.secondary }]}>{t('voiceActivity.empty')}</Text>
        ) : panel.messages.map((message) => (
          <View
            key={message.id}
            style={[
              styles.message,
              message.role === 'user'
                ? [styles.userMessage, { backgroundColor: theme.colors.surface.inset }]
                : styles.assistantMessage,
            ]}
          >
            <Text style={[styles.messageText, { color: theme.colors.text.primary }]} selectable>
              {message.text}
            </Text>
          </View>
        ))}
      </ScrollView>
      {error ? (
        <Text accessibilityRole="alert" style={[styles.errorText, { color: theme.colors.status.error }]} selectable>
          {error}
        </Text>
      ) : null}
      <View style={styles.inputRow}>
        <TextInput
          testID="desktop-voice-bar-chat-input"
          accessibilityLabel={t('voiceAssistant.chatPlaceholder')}
          placeholder={t('voiceAssistant.chatPlaceholder')}
          placeholderTextColor={theme.colors.text.secondary}
          autoFocus
          multiline
          numberOfLines={Math.min(CHAT_INPUT_MAX_LINES, draft.split(/\r\n|\r|\n/).length)}
          blurOnSubmit={false}
          value={draft}
          onChangeText={setDraft}
          onKeyPress={handleKeyPress}
          style={[
            styles.input,
            { color: theme.colors.text.primary, borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.inset },
            webInputControlStyle,
          ]}
        />
        <PrimaryCircleIconButton
          testID="desktop-voice-bar-chat-send"
          onPress={send}
          active={draft.trim().length > 0}
          disabled={draft.trim().length === 0}
          loading={panel.sending}
          accessibilityLabel={t('common.send')}
        >
          <Icon name="paper-plane-tilt" size={18} color={theme.colors.button?.primary?.tint ?? theme.colors.text.primary} />
        </PrimaryCircleIconButton>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 12,
    gap: 10,
  },
  messages: {
    maxHeight: 220,
  },
  messagesContent: {
    gap: 8,
  },
  emptyText: {
    ...Typography.default(),
    fontSize: 12,
    lineHeight: 16,
  },
  message: {
    maxWidth: '88%',
  },
  userMessage: {
    alignSelf: 'flex-end',
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  assistantMessage: {
    alignSelf: 'flex-start',
  },
  messageText: {
    ...Typography.default(),
    fontSize: 13,
    lineHeight: 18,
  },
  errorText: {
    ...Typography.default(),
    fontSize: 12,
    lineHeight: 16,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
  },
  input: {
    flex: 1,
    minHeight: 32,
    maxHeight: 96,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingTop: 7,
    paddingBottom: 6,
    fontSize: 13,
    lineHeight: 18,
  },
});
