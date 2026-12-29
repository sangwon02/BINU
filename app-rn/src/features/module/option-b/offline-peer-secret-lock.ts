import { useEffect } from 'react';

import { wsPresenceChangeEventSchema } from '@/api/ws/events';
import { wsPresenceFriendsSubscribe } from '@/api/ws/outbound';
import { chatSocket } from '@/api/ws/socket-client';
import { peekCtDoubleHeader } from '@/crypto/normal/envelope';

import type { CtDoublePendingStore } from './ct-double-pending-store';
import { kauthorRelayDispatcher } from './kauthor-relay-dispatcher';
import type { AuthorId } from './types';

/**
 * 상대가 앱을 강제종료하면 그 사람의 비밀 메시지를 바로 가린다 (2026-10-17).
 *
 * 모듈을 떼면 작성자 앱이 `author_offline` 을 보내 상대 화면이 즉시 잠긴다. 그런데 앱을
 * 강제종료하면 그 신호를 보낼 틈이 없어서, 잠금이 생존 증명 침묵(90초 ·
 * `author-alive-tracker`)에만 기대고 그동안 메시지가 그대로 보였다.
 *
 * 서버는 이미 사용자의 **마지막 연결이 끊기는 순간** 그 사람을 팔로우하는 친구들에게
 * `presence_change(status=offline)` 를 보낸다 — 앱이 구독하지 않아 아무도 받지 않았을
 * 뿐이다. 강제종료는 OS 가 소켓을 바로 닫으므로 이 신호가 곧바로 온다. 받으면 모듈을
 * 뗐을 때와 같은 잠금을 돌린다(`lockAuthorWentOffline`). 서버 수정은 없다.
 *
 * ## 백그라운드는 잠그지 않는다 (2026-10-21 · 사용자 결정: "완전히 종료할 때만")
 *
 * iOS 는 백그라운드로 가면 앱이 멈추고, 서버가 응답 없는 소켓을 20~40초 뒤에 끊는다 —
 * 그것도 같은 `offline` 이라 다른 앱을 잠깐 보고 와도 상대 화면이 잠겼다(실측 30초).
 * 서버가 이제 `reason` 을 붙인다: 살아 있던 소켓이 끊기면 `'closed'`, 이미 조용하던
 * 소켓이면 `'stale'`(`ChatSocket` 의 5초 신호로 가른다). `'stale'` 만 건너뛴다 — 이유가
 * 없으면(옛 서버 · 옛 앱) 예전처럼 잠근다. 오래 멈춰 있으면 생존 증명 침묵(90초)이 그대로
 * 잠근다.
 */

/** `presence_change` 프레임이 "이 작성자를 잠가라" 인지 — 맞으면 작성자 id, 아니면 null. */
export function offlinePeerFromPresence(event: unknown, me: string): string | null {
  const parsed = wsPresenceChangeEventSchema.safeParse(event);
  if (!parsed.success) return null;
  const { status, user, reason } = parsed.data;
  if (status !== 'offline') return null;
  if (reason === 'stale') return null;
  if (typeof user !== 'string' || user === '' || user === me) return null;
  return user;
}

/** `presence_change` 프레임이 "이 사람이 다시 접속했다" 인지 — 맞으면 그 사람 id, 아니면 null. */
export function onlinePeerFromPresence(event: unknown, me: string): string | null {
  const parsed = wsPresenceChangeEventSchema.safeParse(event);
  if (!parsed.success) return null;
  const { status, user } = parsed.data;
  if (status !== 'online') return null;
  if (typeof user !== 'string' || user === '' || user === me) return null;
  return user;
}

/**
 * 이 작성자의 키가 없어 못 연 **비밀 1:1** 메시지들의 K_author 축 (2026-10-20).
 *
 * 축은 봉투 겉면 헤더에 있다 — v3 는 방 id, v2 는 나 자신 (`normal-message-ws` 와 같은
 * 규칙). 큐는 그대로 둔다: 꺼내 보고 다시 넣는다. 비밀 그룹 항목은 다른 경로(GKEK)라 뺀다.
 *
 * ## 왜 필요한가
 *
 * 작성자 앱이 꺼져 있을 때 온 첫 비밀 메시지는 키 요청이 `author_offline` 으로 실패하고,
 * 그 실패로는 서버에 둘의 관계 행이 생기지 않는다. 그래서 작성자가 나중에 모듈을 붙여
 * `author_online` 을 보내도 이 사람에게는 복구 신호가 오지 않아, 다시 접속하기 전까지
 * 메시지가 잠긴 채였다. 작성자가 접속하는 순간(서버의 `presence_change`) 다시 요청하면 —
 * 그 요청이 작성자에게 닿으면서 관계 행이 생기고, 모듈이 아직이면 이후 `author_online` 이
 * 정상적으로 온다.
 */
export function pendingSecretKAuthorAxes(
  store: CtDoublePendingStore,
  authorId: string,
  me: string,
): string[] {
  if (store.sizeByAuthor(authorId) === 0) return [];
  const entries = store.drainByAuthor(authorId);
  const axes = new Set<string>();
  for (const entry of entries) {
    store.enqueue(entry);
    if (entry.groupId !== undefined) continue;
    try {
      axes.add(peekCtDoubleHeader(entry.ctDouble).roomId ?? me);
    } catch {
      // 깨진 봉투 — 재처리 때 processDelivery 가 보고한다.
    }
  }
  return [...axes];
}

/** 앱 전역에서 한 번 — 방 화면이 열려 있지 않아도 잠겨야 한다. */
export function useOfflinePeerSecretLock(username: string): void {
  useEffect(() => {
    if (username === '') return undefined;
    const subscribe = () => chatSocket.send(wsPresenceFriendsSubscribe());
    // 이미 열려 있으면 지금 보내고, 다시 열릴 때마다 또 보낸다(구독은 소켓 단위다).
    if (chatSocket.connected) subscribe();
    const offOpen = chatSocket.onType('ws_open', subscribe);
    const offPresence = chatSocket.onType('presence_change', (event) => {
      const author = offlinePeerFromPresence(event, username);
      if (author === null) return;
      if (kauthorRelayDispatcher.lockAuthorWentOffline(author as AuthorId, username)) {
        console.warn(`[secret-lock] 상대 앱 연결 끊김 · 비밀 메시지 즉시 잠금 · author=${author}`);
      }
    });
    return () => {
      offOpen();
      offPresence();
    };
  }, [username]);
}
