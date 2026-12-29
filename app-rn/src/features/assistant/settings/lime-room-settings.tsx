import { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { figmaNeutral, redesignColors } from '@/theme/redesign';

import { assistantService } from '../assistant-service';
import { useAssistantStore } from '../assistant-store';
import { dayText, timeText } from '../companion/lime-copy';
import type { MemoryEdit, RoomMemoryJSON } from '../memory/room-memory';
import type { Suggestion, SuggestionStatus } from '../suggestion';

/**
 * 방 설정의 ‘라임이’ — 이 방에서 AI 가 기억한 것(진행 중 약속의 날짜 · 시간 · 장소, 최근 장소)과 라임이가 찾은 약속.
 *
 * - 기억은 하나씩 · 모두 지울 수 있다. 저장한 일정 · 약속 전 알림은 지우지 않는다(캘린더에서 지운다).
 * - 찾은 약속은 상태(대기 · 닫음 · 저장됨 · 거둠)와 함께 보이고, 닫은 것 · 대기 중인 것은 ‘다시 보기’ 로 라임이가
 *   다시 말하게 할 수 있다(시트를 닫고 방에서 “!” 부터).
 * 일반 방에서만 그린다(비밀방은 분석하지 않는다).
 */

const SLOT_LABEL = { d: ['Date', '날짜'], h: ['Time', '시간'], l: ['Place', '장소'] } as const;

export function LimeRoomSettings({ roomId, onClose }: { roomId: string; onClose: () => void }) {
  const t = useT();
  const [memory, setMemory] = useState<RoomMemoryJSON | null>(null);
  const [loaded, setLoaded] = useState(false);
  const stored = useAssistantStore((s) => s.byRoom[roomId]);
  const [saved, setSaved] = useState<Suggestion[]>([]);

  useEffect(() => {
    let alive = true;
    void Promise.all([
      assistantService.roomMemory(roomId),
      assistantService.roomSuggestions(roomId),
    ]).then(([m, list]) => {
      if (!alive) return;
      setMemory(m);
      setSaved(list);
      setLoaded(true);
    });
    return () => {
      alive = false;
    };
  }, [roomId]);

  const edit = useCallback(
    (item: MemoryEdit) => {
      void assistantService.editMemory(roomId, item).then(setMemory);
    },
    [roomId],
  );

  // 방이 열려 있으면 스토어가 최신이다.
  const suggestions = (stored ?? saved).filter((s) => s.kind !== 'duplicate').slice(0, 10);
  const plan = memory?.plan ?? null;
  const slots = plan
    ? (['d', 'h', 'l'] as const).filter((k) => plan[k]).map((k) => ({ key: k, v: plan[k]!.v }))
    : [];
  const places = memory?.places ?? [];
  if (!loaded || (slots.length === 0 && places.length === 0 && suggestions.length === 0)) {
    return null;
  }

  const statusLabel = (status: SuggestionStatus) =>
    ({
      pending: t('Waiting', '대기'),
      shown: t('Waiting', '대기'),
      dismissed: t('Closed', '닫음'),
      accepted: t('Saved', '저장됨'),
      withdrawn: t('Withdrawn', '거둠'),
    })[status];

  return (
    <View style={styles.block} testID="lime-room-settings">
      <View style={styles.head}>
        <Text style={styles.title}>{t('What Lime remembers', 'AI가 기억한 것')}</Text>
        {slots.length + places.length > 0 ? (
          <Pressable
            onPress={() => edit({ kind: 'all' })}
            hitSlop={8}
            accessibilityRole="button"
            testID="lime-room-memory-clear"
          >
            <Text style={styles.action}>{t('Clear all', '모두 지우기')}</Text>
          </Pressable>
        ) : null}
      </View>
      {slots.length + places.length === 0 ? (
        <Text style={styles.empty}>{t('Nothing remembered.', '기억한 것이 없어요.')}</Text>
      ) : null}
      {slots.map((s) => (
        <Item
          key={s.key}
          label={t(SLOT_LABEL[s.key][0], SLOT_LABEL[s.key][1])}
          value={s.v}
          onRemove={() => edit({ kind: 'slot', key: s.key })}
          testID={`lime-room-memory-slot-${s.key}`}
        />
      ))}
      {places.map((p) => (
        <Item
          key={`${p.v}:${p.m}`}
          label={t('Recent place', '최근 장소')}
          value={p.v}
          onRemove={() => edit({ kind: 'place', v: p.v, m: p.m })}
          testID={`lime-room-memory-place-${p.m}`}
        />
      ))}

      {suggestions.length > 0 ? (
        <>
          <Text style={[styles.title, styles.second]}>
            {t('Plans Lime found', '라임이가 찾은 약속')}
          </Text>
          {suggestions.map((s) => {
            const when =
              s.kind === 'travel'
                ? (s.destination ?? '')
                : s.startAt != null
                  ? `${dayText(s.startAt)} ${timeText(s.startAt)}`
                  : t('Time not set', '시간 미정');
            const canReopen = s.status === 'dismissed' || s.status === 'shown';
            return (
              <View key={s.id} style={styles.item} testID={`lime-room-suggestion-${s.id}`}>
                <View style={styles.itemText}>
                  <Text style={styles.value} numberOfLines={1}>
                    {when}
                    {s.kind !== 'travel' && s.place ? ` · ${s.place}` : ''}
                  </Text>
                  <Text style={styles.label}>{statusLabel(s.status)}</Text>
                </View>
                {canReopen ? (
                  <Pressable
                    onPress={() => {
                      void assistantService.setSuggestionStatus(roomId, s.id, 'pending');
                      onClose();
                    }}
                    hitSlop={8}
                    accessibilityRole="button"
                    testID={`lime-room-suggestion-reopen-${s.id}`}
                  >
                    <Text style={styles.action}>{t('Show again', '다시 보기')}</Text>
                  </Pressable>
                ) : null}
              </View>
            );
          })}
        </>
      ) : null}
    </View>
  );
}

function Item({
  label,
  value,
  onRemove,
  testID,
}: {
  label: string;
  value: string;
  onRemove: () => void;
  testID: string;
}) {
  const t = useT();
  return (
    <View style={styles.item} testID={testID}>
      <View style={styles.itemText}>
        <Text style={styles.label}>{label}</Text>
        <Text style={styles.value} numberOfLines={1}>
          {value}
        </Text>
      </View>
      <Pressable
        onPress={onRemove}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={t(`Forget ${value}`, `${value} 지우기`)}
        testID={`${testID}-remove`}
      >
        <Text style={styles.action}>{t('Forget', '지우기')}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  block: {
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#3A3A3A',
    gap: 8,
  },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { color: redesignColors.lime, fontSize: 14, fontFamily: fontFamily.semibold },
  second: { marginTop: 8 },
  action: { color: figmaNeutral.n300, fontSize: 13, fontFamily: fontFamily.medium },
  empty: { color: figmaNeutral.n400, fontSize: 13, fontFamily: fontFamily.regular },
  item: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  itemText: { flex: 1 },
  label: { color: figmaNeutral.n400, fontSize: 12, fontFamily: fontFamily.regular },
  value: { color: redesignColors.onDarkPrimary, fontSize: 14, fontFamily: fontFamily.medium },
});
