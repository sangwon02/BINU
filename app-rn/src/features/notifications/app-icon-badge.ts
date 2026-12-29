import * as Notifications from 'expo-notifications';
import { useEffect, useMemo } from 'react';
import { AppState, Platform } from 'react-native';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { useConversationList } from '@/api/hooks/useConversations';
import { toConversationRow, type ChatRow } from '@/features/chats/chats-model';
import { CHATS_FILTER, unreadCountByFilter } from '@/features/chats/chats-selectors';
import { getOrCreateDeviceId } from '@/features/module/ble/module-binding';
import { useAuthStore } from '@/store/auth-store';

import { useUnreadStore } from './unread-store';

/**
 * 앱 아이콘 숫자 (2026-10-20) — 아이폰 홈 화면 아이콘의 안읽음 수.
 *
 * ## 무엇을 세나
 *
 * 채팅 목록 "General" 탭 숫자와 같다 — 일반 1:1 + 일반 단톡, 알림을 끈 방도 포함.
 * **비밀채팅(1:1 · 단톡)은 세지 않는다.** 아이콘은 앱 밖 · 모듈 게이트 밖에서 보이므로,
 * 여기에 비밀 메시지가 잡히면 "비밀채팅은 알리지 않는다" 는 규칙을 깬다.
 *
 * ## 앱이 꺼져 있을 때
 *
 * 그때는 서버가 알림에 숫자를 실어야 아이콘이 바뀐다. 서버는 봉투를 못 열어 안읽음을 셀 수
 * 없으니, 여기서 지금 숫자를 알려 주고(`POST /push/badge`) 서버는 그 뒤로 보낸 알림 수를
 * 더한다 (`services/push.py::_next_badge`). 숫자가 바뀔 때(1초 모아서)와 백그라운드로 갈 때
 * 알린다. 앱을 다시 열면 이 훅이 정확한 숫자로 돌려놓는다.
 *
 * ## 안드로이드
 *
 * 아무것도 하지 않는다. 안드로이드 런처는 아이콘 숫자 · 점을 **알림 개수**로 그린다. 그리고
 * `setBadgeCountAsync(0)` 은 안드로이드에서 알림을 전부 지운다(expo-notifications
 * `BadgeHelper`) — 앱을 열 때마다 알림창이 비면 안 된다.
 */

/** 아이콘 숫자 — 목록 General 탭 숫자와 같은 규칙. */
export function appIconBadgeCount(rows: ChatRow[], counts: Record<string, number>): number {
  return unreadCountByFilter(rows, counts)[CHATS_FILTER.normal];
}

/** 숫자가 바뀐 뒤 서버에 알리기까지 모으는 시간 — 메시지가 몰려 와도 요청은 한 번. */
export const BADGE_REPORT_DEBOUNCE_MS = 1_000;

export interface AppIconBadgeDeps {
  /** 아이콘에 숫자를 그린다. */
  setIconBadge(count: number): Promise<unknown>;
  /** 서버에 알린다. 이 기기의 알림 토큰이 아직 없으면 false. */
  report(count: number): Promise<boolean>;
}

export class AppIconBadgeSync {
  private latest: number | null = null;
  private shown: number | null = null;
  private reported: number | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** 서버 알림은 한 번에 하나 — 겹치면 늦게 끝난 옛 숫자가 기준을 덮는다(2026-12-01). 끝나면 다음 것. */
  private inFlight = false;
  private queued: boolean | null = null;
  /** 로그아웃마다 바뀐다 — 그 전에 떠난 알림의 결과는 새 로그인 상태에 남기지 않는다. */
  private generation = 0;

  constructor(
    private readonly deps: AppIconBadgeDeps,
    private readonly debounceMs: number = BADGE_REPORT_DEBOUNCE_MS,
  ) {}

  /** 지금 숫자. 아이콘은 바로, 서버는 잠시 모았다가. */
  update(count: number): void {
    this.latest = count;
    if (count !== this.shown) this.paint(count);
    if (count === this.reported) {
      this.clearTimer();
      return;
    }
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.send(false);
    }, this.debounceMs);
    (this.timer as { unref?: () => void }).unref?.();
  }

  /**
   * 백그라운드로 간다 — 기다리지 않고 지금 알린다. 숫자가 같아도 보낸다: 그사이 서버가 보낸
   * 알림이 앱에서는 숫자를 바꾸지 않았을 수 있다(못 연 메시지 등). 기준을 다시 잡아야
   * 꺼져 있는 동안의 숫자가 부풀지 않는다.
   */
  flush(): void {
    this.clearTimer();
    void this.send(true);
  }

  /**
   * 앱으로 돌아왔다 (2026-12-01) — 앱이 꺼져 있던 동안 알림이 아이콘을 바꿨을 수 있다. 숫자가 같아도
   * 다시 그리고 서버 기준도 다시 잡는다. 예전엔 "같은 숫자" 라 건너뛰어, 알림이 올린 숫자가 앱을 열어도 남았다.
   */
  resume(): void {
    if (this.latest === null) return;
    this.paint(this.latest);
    this.clearTimer();
    void this.send(true);
  }

  /** 로그아웃 · 계정 전환 — 아이콘을 비우고 기억을 지운다. */
  reset(): void {
    this.clearTimer();
    this.generation += 1;
    this.latest = null;
    this.reported = null;
    this.queued = null;
    this.paint(0);
  }

  /** 아이콘에 그린다. 그리지 못했으면(배지 권한 없음 등) 기억하지 않아 다음에 다시 그린다. */
  private paint(count: number): void {
    this.shown = count;
    const forget = () => {
      if (this.shown === count) this.shown = null;
    };
    void this.deps
      .setIconBadge(count)
      .then((ok) => {
        if (ok === false) forget();
      })
      .catch(forget);
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private async send(force: boolean): Promise<void> {
    if (this.inFlight) {
      this.queued = (this.queued ?? false) || force;
      return;
    }
    const count = this.latest;
    if (count === null) return;
    if (!force && count === this.reported) return;
    const generation = this.generation;
    this.inFlight = true;
    try {
      // 토큰 행이 없으면(알림 권한 전 · 등록 전) 기억하지 않는다 — 생긴 뒤에 다시 보낸다.
      if ((await this.deps.report(count)) && generation === this.generation) this.reported = count;
    } catch {
      // 망이 없으면 다음 변화나 다음 백그라운드 때 다시 보낸다.
    } finally {
      this.inFlight = false;
      const again = this.queued;
      this.queued = null;
      if (again !== null) void this.send(again);
    }
  }
}

async function reportBadgeToServer(count: number): Promise<boolean> {
  const deviceId = await getOrCreateDeviceId();
  if (!deviceId) return false;
  const res = await apiClient.request<{ updated?: boolean }>(endpoints.pushBadge, {
    method: 'POST',
    body: { device_id: deviceId, count },
  });
  return res?.updated !== false;
}

export const appIconBadge = new AppIconBadgeSync({
  setIconBadge: (count) => Notifications.setBadgeCountAsync(count),
  report: reportBadgeToServer,
});

/** 로그아웃 정리에서 부른다. 안드로이드는 건드리지 않는다(위 주석). */
export function clearAppIconBadge(): void {
  if (Platform.OS !== 'ios') return;
  appIconBadge.reset();
}

/** 로그인한 셸에 한 번 마운트한다 (`(app)/_layout.tsx`). */
export function useAppIconBadge(): void {
  const username = useAuthStore((state) => state.username);
  const conversations = useConversationList();
  const counts = useUnreadStore((state) => state.counts);
  const count = useMemo(
    () =>
      appIconBadgeCount(
        conversations.list.map((summary) => toConversationRow(summary, username)),
        counts,
      ),
    [conversations.list, counts, username],
  );
  // 첫 목록을 받기 전에는 0 을 쓰지 않는다 — 꺼져 있는 동안 서버가 올려 둔 숫자를 지운다.
  const ready = Platform.OS === 'ios' && username !== null && !conversations.loading;

  useEffect(() => {
    if (!ready) return;
    appIconBadge.update(count);
  }, [ready, count]);

  useEffect(() => {
    if (Platform.OS !== 'ios' || username === null) return undefined;
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'background') appIconBadge.flush();
      if (next === 'active') appIconBadge.resume();
    });
    return () => sub.remove();
  }, [username]);
}
