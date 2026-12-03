import * as React from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { MarkdownView } from '@/components/markdown/MarkdownView';
import { Icon } from '@/components/ui/icons/Icon';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import type { DesktopVoiceBarAction } from './desktopVoiceBarActions';
import type { DesktopVoiceBarAttention } from './desktopVoiceBarModel';

/**
 * A session waiting on you. An option answers it like the transcript's option buttons; the first is the suggested one.
 * The title row folds the card to one line and opens it again.
 */
export function DesktopVoiceBarAttentionCard(props: Readonly<{
  attention: DesktopVoiceBarAttention;
  onAction: (action: DesktopVoiceBarAction) => void;
  onOpenSession: (sessionId: string) => void;
}>): React.ReactElement {
  const { theme } = useUnistyles();
  const { attention, onAction } = props;
  const options = attention.canAnswer ? attention.options : [];
  const primaryFill = theme.colors.text.primary;
  const primaryInk = theme.colors.surface.base;

  const toggle = () => onAction({ kind: 'setAttentionCollapsed', key: attention.key, collapsed: !attention.collapsed });

  return (
    <View style={[styles.card, { backgroundColor: theme.colors.surface.base, borderColor: theme.colors.border.default }]}>
      <Pressable
        testID="desktop-voice-bar-attention-toggle"
        accessibilityRole="button"
        accessibilityLabel={attention.collapsed ? t('common.expand') : t('common.collapse')}
        accessibilityState={{ expanded: !attention.collapsed }}
        onPress={toggle}
        style={({ pressed }) => [styles.header, { opacity: pressed ? 0.72 : 1 }]}
      >
        <StatusDot color={theme.colors.status.connecting} size={7} />
        <Text style={[styles.title, { color: theme.colors.text.primary }]} numberOfLines={1}>{attention.title}</Text>
        {/* The card sits above the bar: up opens it, down folds it toward the bar. */}
        <Icon name={attention.collapsed ? 'caret-up' : 'caret-down'} size={14} color={theme.colors.text.secondary} />
      </Pressable>
      {attention.collapsed ? null : (
        <>
          {attention.message ? (
            <ScrollView style={styles.messageScroll}>
              <MarkdownView markdown={attention.message} textStyle={styles.message} selectable />
            </ScrollView>
          ) : null}
          <View style={styles.actions}>
            {options.map((option, index) => (
              <Pressable
                key={`${index}:${option}`}
                testID={`desktop-voice-bar-option-${index}`}
                accessibilityRole="button"
                accessibilityLabel={option}
                onPress={() => onAction({ kind: 'answer', sessionId: attention.sessionId, option })}
                style={({ pressed }) => [
                  styles.option,
                  index === 0
                    ? { backgroundColor: primaryFill, borderColor: primaryFill }
                    : { backgroundColor: theme.colors.surface.inset, borderColor: theme.colors.border.default },
                  { opacity: pressed ? 0.72 : 1 },
                ]}
              >
                {index === 0 ? <Icon name="star" size={12} color={primaryInk} /> : null}
                <Text style={[styles.optionText, { color: index === 0 ? primaryInk : theme.colors.text.primary }]} numberOfLines={2}>
                  {option}
                </Text>
              </Pressable>
            ))}
            <Pressable
              testID="desktop-voice-bar-attention-open"
              accessibilityRole="button"
              accessibilityLabel={t('common.open')}
              onPress={() => props.onOpenSession(attention.sessionId)}
              style={({ pressed }) => [styles.option, styles.openButton, { opacity: pressed ? 0.72 : 1 }]}
            >
              <Text style={[styles.optionText, { color: theme.colors.text.secondary }]}>{t('common.open')}</Text>
            </Pressable>
          </View>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 12,
    gap: 8,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 24,
  },
  title: {
    ...Typography.default('semiBold'),
    flex: 1,
    fontSize: 14,
    lineHeight: 18,
  },
  messageScroll: {
    maxHeight: 130,
  },
  message: {
    ...Typography.default(),
    fontSize: 13,
    lineHeight: 18,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    maxWidth: '100%',
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  optionText: {
    ...Typography.default('semiBold'),
    fontSize: 12,
    lineHeight: 16,
    flexShrink: 1,
  },
  openButton: {
    borderColor: 'transparent',
  },
});
