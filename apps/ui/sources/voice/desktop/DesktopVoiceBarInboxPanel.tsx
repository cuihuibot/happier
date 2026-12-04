import * as React from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { formatShortRelativeTimeAt } from '@/utils/time/formatShortRelativeTime';

import type { DesktopVoiceBarAction } from './desktopVoiceBarActions';
import type { DesktopVoiceBarNotification } from './desktopVoiceBarModel';

const AGE_REFRESH_MS = 30_000;

function useNow(): number {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), AGE_REFRESH_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** Sessions waiting on you, newest first: open one to read and answer it, or dismiss it until it replies again. */
export function DesktopVoiceBarInboxPanel(props: Readonly<{
  items: readonly DesktopVoiceBarNotification[];
  onAction: (action: DesktopVoiceBarAction) => void;
}>): React.ReactElement {
  const { theme } = useUnistyles();
  const { items, onAction } = props;
  const now = useNow();
  const unreadKeys = items.filter((item) => item.unread).map((item) => item.key);

  return (
    <View testID="desktop-voice-bar-inbox" style={[styles.card, { backgroundColor: theme.colors.surface.base, borderColor: theme.colors.border.default }]}>
      <View style={styles.header}>
        <Text style={[styles.title, { color: theme.colors.text.primary }]} numberOfLines={1}>
          {t('voiceAssistant.notificationsTitle')}
        </Text>
        {unreadKeys.length > 0 ? (
          <Pressable
            testID="desktop-voice-bar-inbox-mark-all-read"
            accessibilityRole="button"
            onPress={() => onAction({ kind: 'markAllRead', keys: unreadKeys })}
            style={({ pressed }) => ({ opacity: pressed ? 0.72 : 1 })}
          >
            <Text style={[styles.link, { color: theme.colors.text.link }]}>{t('voiceAssistant.notificationsMarkAllRead')}</Text>
          </Pressable>
        ) : null}
      </View>
      <ScrollView style={styles.list}>
        {items.map((item) => {
          const age = item.createdAt === null ? '' : formatShortRelativeTimeAt(item.createdAt, now);
          const chipColors = item.state === 'error'
            ? { backgroundColor: theme.colors.status.error, color: theme.colors.surface.base }
            : { backgroundColor: theme.colors.surface.inset, color: theme.colors.text.primary };
          return (
            <Pressable
              key={item.key}
              testID={`desktop-voice-bar-notification-${item.key}`}
              accessibilityRole="button"
              accessibilityLabel={item.title}
              onPress={() => onAction({ kind: 'openNotification', key: item.key })}
              style={({ pressed }) => [styles.row, { borderTopColor: theme.colors.border.default, opacity: pressed ? 0.72 : 1 }]}
            >
              <View style={styles.unreadSlot}>
                {item.unread ? (
                  <View testID={`desktop-voice-bar-notification-unread-${item.key}`} style={[styles.unreadDot, { backgroundColor: theme.colors.text.link }]} />
                ) : null}
              </View>
              <View style={styles.rowBody}>
                <View style={styles.rowTitleLine}>
                  <Text
                    style={[item.unread ? styles.rowTitleUnread : styles.rowTitle, { color: theme.colors.text.primary }]}
                    numberOfLines={1}
                  >
                    {item.title}
                  </Text>
                  <Text style={[styles.chip, { backgroundColor: chipColors.backgroundColor, color: chipColors.color }]}>
                    {item.state === 'error' ? t('voiceAssistant.notificationsError') : t('voiceAssistant.notificationsNeedsYou')}
                  </Text>
                  <Text style={[styles.age, { color: theme.colors.text.secondary }]}>{age}</Text>
                </View>
                {item.preview ? (
                  <Text style={[styles.preview, { color: theme.colors.text.secondary }]} numberOfLines={1}>{item.preview}</Text>
                ) : null}
              </View>
              <Pressable
                testID={`desktop-voice-bar-notification-dismiss-${item.key}`}
                accessibilityRole="button"
                accessibilityLabel={t('voiceAssistant.notificationsDismiss')}
                hitSlop={6}
                onPress={(event) => {
                  event?.stopPropagation?.();
                  onAction({ kind: 'dismissNotification', key: item.key });
                }}
                style={({ pressed }) => [styles.dismiss, { opacity: pressed ? 0.6 : 1 }]}
              >
                <Icon name="x" size={12} color={theme.colors.text.secondary} />
              </Pressable>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingTop: 10,
    paddingBottom: 4,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingBottom: 8,
  },
  title: {
    ...Typography.default('semiBold'),
    flex: 1,
    fontSize: 14,
    lineHeight: 18,
  },
  link: {
    ...Typography.default(),
    fontSize: 12,
    lineHeight: 16,
  },
  list: {
    maxHeight: 300,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  unreadSlot: {
    width: 8,
    paddingTop: 5,
  },
  unreadDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  rowBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  rowTitleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  rowTitle: {
    ...Typography.default(),
    flexShrink: 1,
    fontSize: 13,
    lineHeight: 17,
  },
  rowTitleUnread: {
    ...Typography.default('semiBold'),
    flexShrink: 1,
    fontSize: 13,
    lineHeight: 17,
  },
  chip: {
    ...Typography.default('semiBold'),
    fontSize: 10,
    lineHeight: 14,
    paddingHorizontal: 6,
    borderRadius: 6,
    overflow: 'hidden',
  },
  age: {
    ...Typography.default(),
    marginLeft: 'auto',
    fontSize: 11,
    lineHeight: 14,
  },
  preview: {
    ...Typography.default(),
    fontSize: 12,
    lineHeight: 16,
  },
  dismiss: {
    paddingTop: 2,
  },
});
