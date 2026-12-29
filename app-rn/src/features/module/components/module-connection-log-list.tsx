import { StyleSheet, Text, View } from 'react-native';

import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';

import { formatConnectionTime, useModuleConnectionLog } from '../module-connection-log';
import { dsColor } from '@/theme/design-system';

/**
 * 설정 화면에 보이는 최근 연결/끊김 줄 수. 2026-09-25 요청으로 10 → 4. 저장은 그대로
 * 50개까지 한다(`MAX_ENTRIES`) — 화면에서 덜 보여줄 뿐 기록을 버리지는 않는다.
 */
export const MAX_SHOWN = 4;

/** Dim gray for the empty-state second line — same value as list-hero's HERO_TITLE. */
const DIM = dsColor.neutral.n400;

/**
 * Recent module connect/disconnect history for the settings 보안 모듈 page. A
 * green dot + "Connected" for an attach, a muted dot + "Disconnected" for a
 * detach, each with a friendly timestamp. Reads the persisted
 * {@link useModuleConnectionLog} store.
 *
 * 2026-09 리디자인: 빈 화면을 목업의 2줄 중앙정렬 카드(제목+안내)로 바꿨다. 색도
 * 이 화면 전용이던 `useTheme()`/`palette.binuLime` 대신 `redesignColors` 로 맞췄다 —
 * 이 컴포넌트는 settings-screen 에서만 쓰여 다른 화면에 영향이 없다.
 */
export function ModuleConnectionLogList() {
  const entries = useModuleConnectionLog((s) => s.entries);
  const t = useT();

  if (entries.length === 0) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyTitle}>
          {t('No connection history yet', '아직 연결 기록이 없어요')}
        </Text>
        <Text style={styles.emptyBody}>
          {t('Your connection activity will appear here', '모듈 연결 기록이 여기에 표시돼요')}
        </Text>
      </View>
    );
  }

  return (
    <View style={styles.list}>
      {entries.slice(0, MAX_SHOWN).map((entry, index) => {
        const connected = entry.event === 'connected';
        return (
          <View key={`${entry.at}-${index}`} style={styles.row}>
            <View
              style={[
                styles.dot,
                {
                  backgroundColor: connected ? redesignColors.lime : redesignColors.onDarkSecondary,
                },
              ]}
            />
            <Text style={styles.label}>
              {connected ? t('Connected', '연결됨') : t('Disconnected', '연결 끊김')}
            </Text>
            <Text style={styles.time}>{formatConnectionTime(entry.at)}</Text>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  label: {
    fontSize: 14,
    fontFamily: fontFamily.semibold,
    color: redesignColors.onDarkPrimary,
    width: 96,
  },
  time: {
    fontSize: 13,
    flex: 1,
    color: redesignColors.onDarkSecondary,
    fontFamily: fontFamily.regular,
  },
  empty: { alignItems: 'center', paddingVertical: 8 },
  emptyTitle: {
    fontSize: 15,
    fontFamily: fontFamily.medium,
    color: redesignColors.onDarkSecondary,
    textAlign: 'center',
  },
  emptyBody: {
    marginTop: 4,
    fontSize: 13,
    fontFamily: fontFamily.regular,
    color: DIM,
    textAlign: 'center',
  },
});
