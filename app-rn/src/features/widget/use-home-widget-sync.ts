import { useEffect, useMemo } from 'react';
import { AppState, Platform } from 'react-native';

import { useConversationList } from '@/api/hooks/useConversations';
import { toConversationRow } from '@/features/chats/chats-model';
import { useVeilPatternStore } from '@/features/chats/veil-pattern-store';
import { useNotificationMuteStore } from '@/features/notifications/notification-mute-store';
import { widgetEvents } from '@/features/schedule/schedule-model';
import { useScheduleStore } from '@/features/schedule/schedule-store';
import { useNow } from '@/features/schedule/use-now';
import { useUnreadStore } from '@/features/notifications/unread-store';
import { useAuthStore } from '@/store/auth-store';

import {
  homeWidgetSyncPayload,
  isHomeWidgetAvailable,
  liveActivityEvent,
  syncHomeWidget,
  syncLiveActivity,
} from './home-widget';

/**
 * 로그인한 셸에 한 번 마운트한다 (`(app)/_layout.tsx`) — 앱 아이콘 숫자(`useAppIconBadge`)와
 * 같은 자리 · 같은 숫자 규칙.
 *
 * 숫자 · 읽은 방 · 알림 끈 방이 바뀔 때마다 위젯에 알린다(값이 같으면 다시 보내지 않는다).
 * 백그라운드로 갈 때도 한 번 더 보낸다 — 앱이 꺼진 동안 푸시가 올려 둔 임시 숫자의 기준점이다.
 */
export function useHomeWidgetSync(): void {
  const username = useAuthStore((state) => state.username);
  const conversations = useConversationList();
  const counts = useUnreadStore((state) => state.counts);
  const muted = useNotificationMuteStore((state) => state.muted);
  const events = useScheduleStore((state) => state.events);
  // 분 단위 "지금" — 일주일 창 · 지난 일정 거르기에만 쓴다. 결과 JSON 이 같으면 다시 보내지 않는다.
  const now = useNow();
  // 위젯 · 다이내믹 아일랜드의 캐릭터 = 설정에서 고른 마스티콘.
  const masticon = useVeilPatternStore((state) => state.pattern);
  const rows = useMemo(
    () => conversations.list.map((summary) => toConversationRow(summary, username)),
    [conversations.list, username],
  );
  // 지금 기준 일주일 안 · 최대 5개 — 위젯 `sync` 와 Live Activity 가 같이 쓴다. 일정 위젯의 "함께하는
  // 사람" 은 그 일정을 등록한 대화의 목록 제목(1:1 상대 · 단톡 이름)이다.
  const upcoming = useMemo(() => {
    const titles = new Map(rows.map((row) => [row.id, row.title]));
    return widgetEvents(events, now, (id) => titles.get(id));
  }, [events, now, rows]);

  const payload = useMemo(
    () =>
      JSON.stringify({
        ...homeWidgetSyncPayload(
          rows,
          counts,
          Object.keys(muted),
          // 지금 기준 일주일 안 — 지난 일정은 위젯이 시각으로 다시 걸러 낸다.
          upcoming,
        ),
        masticon,
      }),
    [rows, counts, muted, upcoming, masticon],
  );
  // iOS Live Activity — 다음 일정이 한 시간 안이면 카운트다운(창에 드나들 때만 값이 바뀐다).
  const liveActivity = useMemo(
    () => JSON.stringify({ event: liveActivityEvent(upcoming, now) }),
    [upcoming, now],
  );
  // 첫 목록을 받기 전에는 보내지 않는다 — 0 으로 덮으면 꺼져 있는 동안 온 편지가 지워진다.
  const ready = isHomeWidgetAvailable() && username !== null && !conversations.loading;

  useEffect(() => {
    if (!ready) return;
    syncHomeWidget(payload);
  }, [ready, payload]);

  useEffect(() => {
    if (!ready) return undefined;
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'background') syncHomeWidget(payload);
    });
    return () => sub.remove();
  }, [ready, payload]);

  // Live Activity 는 앱이 앞에 있을 때만 시작할 수 있다 — 앞으로 돌아올 때도 한 번 더 보낸다.
  useEffect(() => {
    if (!ready || Platform.OS !== 'ios') return undefined;
    if (AppState.currentState === 'active') syncLiveActivity(liveActivity);
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') syncLiveActivity(liveActivity);
    });
    return () => sub.remove();
  }, [ready, liveActivity]);
}
