import { useQuery } from '@tanstack/react-query';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useReducer } from 'react';
import { AppState } from 'react-native';

import { apiClient, type ApiClient } from '../client';
import { endpoints } from '../endpoints';
import {
  activeNoticesResponseSchema,
  type ActiveNoticesResponse,
  type Notice,
} from '../schemas/notices';

export const noticesKeys = { active: () => ['notices', 'active'] as const };

export interface NoticeSnapshot {
  response: ActiveNoticesResponse;
  receivedAt: number;
}

export async function fetchActiveNotices(
  client: ApiClient = apiClient,
): Promise<NoticeSnapshot | null> {
  try {
    const response = await client.request(endpoints.activeNotices, {
      auth: false,
      schema: activeNoticesResponseSchema,
      timeoutMs: 5_000,
    });
    return { response, receivedAt: Date.now() };
  } catch {
    // 구 서버의 404 · 통신 실패 · 시간 초과는 기존 노션 링크로 조용히 돌아간다.
    // 실패도 빈 결과로 캐시해 이전 공지가 계속 남지 않게 한다.
    return null;
  }
}

function serverNow(snapshot: NoticeSnapshot, now: number): number {
  // 기기의 시계가 서버와 달라도 응답 후 경과 시간만 더해 표시 기간을 맞춘다.
  return Date.parse(snapshot.response.server_time) + Math.max(0, now - snapshot.receivedAt);
}

export function newestActiveNotice(
  snapshot: NoticeSnapshot | null | undefined,
  now = Date.now(),
): Notice | null {
  if (!snapshot) return null;
  const current = serverNow(snapshot, now);
  return (
    snapshot.response.notices
      .filter(
        (notice) =>
          Date.parse(notice.starts_at) <= current &&
          (notice.ends_at === null || current < Date.parse(notice.ends_at)),
      )
      .sort((a, b) => Date.parse(b.starts_at) - Date.parse(a.starts_at))[0] ?? null
  );
}

/** 채팅 목록 진입·복귀 때 갱신하고, 열린 화면에서도 종료 시각에 공지를 숨긴다. */
export function useActiveNotice(): Notice | null {
  const { data, refetch } = useQuery({
    queryKey: noticesKeys.active(),
    queryFn: () => fetchActiveNotices(),
    // 갱신 시점은 아래 화면 포커스가 관리한다. 같은 쿼리의 중복 요청은 캐시가 합친다.
    enabled: false,
    retry: false,
  });
  const [revision, advanceClock] = useReducer((value: number) => value + 1, 0);

  useFocusEffect(
    useCallback(() => {
      advanceClock();
      void refetch();
      const subscription = AppState.addEventListener('change', (state) => {
        if (state !== 'active') return;
        advanceClock();
        void refetch();
      });
      return () => subscription.remove();
    }, [refetch]),
  );

  useEffect(() => {
    if (!data) return;
    const current = serverNow(data, Date.now());
    const next = Math.min(
      ...data.response.notices.flatMap((notice) =>
        [
          Date.parse(notice.starts_at),
          notice.ends_at === null ? Infinity : Date.parse(notice.ends_at),
        ].filter((time) => time > current),
      ),
    );
    if (!Number.isFinite(next)) return;
    // 긴 무기한 대기에 타이머 정수 한도를 넘지 않게 한다.
    const timer = setTimeout(advanceClock, Math.min(next - current, 2_147_483_647));
    return () => clearTimeout(timer);
  }, [data, revision]);

  return newestActiveNotice(data);
}
