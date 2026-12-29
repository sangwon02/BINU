import { useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useT } from '@/features/i18n/language-store';

import { systemNoticeDisplayText, useSystemNoticeStore } from '../system-notice-store';
import { dsColor } from '@/theme/design-system';

/**
 * 방 안 시스템 알림 줄 — "OOO님이 나갔습니다".
 *
 * ## 자리는 **메시지 id** 로 정한다
 *
 * 각 알림은 생길 때 "그 순간 가장 최신이던 메시지" id 를 들고 있다
 * (`SystemNotice.sortTs`). 그 구간을 맡은 셀이 자기 바로 아래에 이 줄을
 * 그린다. 이후 새 메시지는 그 아래에 쌓이므로 알림이 자연히 위로 밀린다.
 *
 * ⚠️ 예전엔 시각으로 구간을 잘라 정했는데(알림 ts vs 메시지 timestamp) 두 값의
 * **출처가 다르다** — 알림은 받는 기기의 `Date.now()`, 메시지는 보낸 기기가 찍은 값.
 * 근소한 차이나 동률만으로 알림이 마지막 말풍선 **위**로 올라갔고, 시각을 끌어올리는
 * 보정을 넣어도 재발했다. id 는 시계와 무관해 그 실패 모드가 없다.
 *
 * 알림이 없으면 **아무것도 그리지 않는다**(빈 View 도 아니다) — 빈 자리가 생기면
 * 말풍선 간격이 벌어진다.
 */
export function SystemNoticeStrip({
  roomId,
  /**
   * 이 셀이 맡는 구간 `[fromTs, toTs)`.
   *
   * `fromTs` 는 이 말풍선의 시각, `toTs` 는 **한 칸 더 최신인** 말풍선의 시각이다
   * (inverted 목록이라 `data[index - 1]`). 가장 최신 말풍선(index 0)은 위쪽 경계가
   * 없으므로 아무것도 맡지 않는다 — 그 구간은 `isBottom` 자리가 맡는다. 구간이
   * 겹치지 않아야 같은 줄이 두 번 그려지지 않는다.
   *
   * ⚠️ ItemSeparatorComponent 로 하면 안 된다: RN 은 separator 에
   * `{highlighted, leadingItem}` 만 넘기고 **trailingItem 은 안 준다** — 그걸 모르고
   * 쓰면 구간이 (-∞, +∞) 가 되어 **모든 말풍선마다** 같은 알림이 반복해 떴다
   * (2026-08-16 실제 발생).
   */
  fromTs,
  toTs,
  /**
   * 화면 **맨 아래**(inverted 리스트의 header) 자리인가.
   *
   * 가장 최신 말풍선보다 뒤에 일어난 사건을 맡는다. 방에 메시지가 하나도 없으면
   * (`newestTs` 미제공) 전부 맡는다 — 아무도 안 맡으면 줄이 조용히 사라지는데,
   * 나갔다는 사실이 소리 없이 없어지는 건 최악이다.
   */
  isBottom = false,
  /** 목록에서 가장 최신인 말풍선의 시각. `isBottom` 일 때만 쓴다. */
  newestTs,
}: {
  roomId: string;
  fromTs?: number;
  toTs?: number;
  isBottom?: boolean;
  newestTs?: number;
}) {
  const t = useT();
  const notices = useSystemNoticeStore((s) => s.byRoom[roomId]);
  // 내가 한 강퇴 · 초대 줄은 서버가 다시 보내 주지 않는다 — 저장해 둔 것을 되살린다
  // (방당 한 번만 읽는다 · `restoreOwn`).
  useEffect(() => {
    void useSystemNoticeStore.getState().restoreOwn(roomId);
  }, [roomId]);
  if (notices === undefined || notices.length === 0) return null;

  const mine = notices.filter((n) => {
    if (isBottom) return newestTs === undefined || n.sortTs >= newestTs;
    if (fromTs === undefined || toTs === undefined) return false;
    return n.sortTs >= fromTs && n.sortTs < toTs;
  });
  if (mine.length === 0) return null;

  // 오래된 것이 위에 오도록. 같은 구간에 초대·나감이 함께 묶였을 때 실제 순서대로
  // 보여야 한다 (2026-08-31 제보).
  const ordered = [...mine].sort((a, b) => a.sortTs - b.sortTs || a.ts - b.ts);

  return (
    <View style={styles.wrap} testID="system-notice-strip">
      {ordered.map((n) => (
        <Text key={`${n.ts}:${n.text}`} style={styles.line} numberOfLines={2}>
          {systemNoticeDisplayText(n.text, t)}
        </Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingVertical: 6, gap: 4 },
  line: {
    alignSelf: 'center',
    color: dsColor.neutral.n400,
    fontSize: 12,
    backgroundColor: dsColor.neutral.n700,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    overflow: 'hidden',
  },
});
