/**
 * `group_kauthor_request` 를 받아 **내 그룹 K_author 를 다시 뿌린다** (2026-10-21).
 *
 * `app-gkek-request-handler` 와 같은 자리(인증 셸)에 마운트한다 — 방 화면이 열려 있든 아니든
 * 답해야 한다. "작성자가 그 방을 열었을 때만 다시 뿌린다" 가 이 기능이 고치는 문제다
 * (`group-kauthor-request-signal` 주석).
 *
 * 멤버 전원이 각자 답한다(방장만이 아니다) — K_author 는 작성자마다 하나씩이다. 모듈이 없으면
 * MINT 가 실패해 조용히 끝난다 — fail-closed 는 그대로다.
 *
 * ## 요청한 사람에게, 요청한 사람별로 (2026-10-21 · 에뮬 실측)
 *
 * 처음엔 같은 방의 요청을 방 단위로 15초에 한 번만 받고 전원에게 다시 뿌렸다. 그런데 재배포는
 * 실시간 릴레이뿐이라 그 순간 연결돼 있지 않던 사람은 못 받는다. 다른 멤버의 요청에 막 답한
 * 직후 앱을 켠 사람이 요청하면 창에 걸려 건너뛰었고, 그 사람은 다음 요청까지 40초 동안 내
 * 메시지를 못 열었다. 그래서 요청한 사람별로 접고, 그 사람에게만 보낸다 — 키가 없는 다른
 * 멤버는 각자 요청한다.
 */

import { useEffect } from 'react';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { parseGroupMembers } from '@/api/hooks/useGroups';
import type { WsSignalEvent } from '@/api/ws/events';
import { chatSocket } from '@/api/ws/socket-client';
import { signalConversationId } from '@/features/chats/signal-axis';
import { useCryptoStore } from '@/store/crypto-store';

import { GROUP_KAUTHOR_REQUEST_SIGNAL } from './group-kauthor-request-signal';
import { mayRelayGroupKAuthorNow } from './room-presence-gate';
import { getGroupSecretModuleClient } from './group-secret-module-provider';
import { useSelfSecretGroupsStore } from './self-secret-groups-store';
import { sealAndRelayKAuthor } from './use-group-kauthor-hydration';

/**
 * 같은 사람의 같은 방 요청을 접는 창 — 같은 순간에 겹친 요청(모듈 준비 · 소켓 연결이 연달아
 * 부른다)만 한 번으로. 길면 "소켓이 붙었으니 다시 요청" 이 이 창에 걸려 무시된다(에뮬 실측).
 */
const RELAY_DEDUP_WINDOW_MS = 2_000;
const relayedAt = new Map<string, number>();
/**
 * 이보다 오래된 요청은 답하지 않는다 — 재접속 때 서버가 쌓아 둔 요청을 한꺼번에 다시 보내는데
 * (2026-10-21 · 출시 전 점검), 그 요청자는 이미 다른 경로로 키를 받았거나 그 방을 떠났다. 답할
 * 때마다 모듈이 키를 다시 봉인하므로, 묵은 요청 수십 장이 모듈을 몇 분씩 붙잡을 수 있었다.
 */
const STALE_REQUEST_MS = 10 * 60_000;

/** 서버가 신호에 찍은 사건 시각(ms). 없거나 못 읽으면 null. */
function requestTimeMs(signal: WsSignalEvent): number | null {
  const raw = (signal as { ts?: unknown }).ts;
  if (typeof raw !== 'string' || raw === '') return null;
  const ms = Date.parse(raw.replace(/(\.\d{3})\d+/, '$1'));
  return Number.isFinite(ms) ? ms : null;
}

/** 테스트 격리용. */
export function __resetGroupKAuthorRelayDedup(): void {
  relayedAt.clear();
}

async function membersOf(groupId: string, mustInclude: string | null): Promise<string[]> {
  const known = useSelfSecretGroupsStore.getState().groups.get(groupId) ?? [];
  // 요청한 사람이 내 목록에 없으면(그 사이 초대됨) 서버 목록으로 다시 본다.
  if (known.length > 0 && (mustInclude === null || known.includes(mustInclude))) return known;
  // 앱을 다시 켜고 그 방을 아직 안 열었으면 목록이 비어 있다 — 서버 멤버 목록으로 채운다.
  try {
    const raw = await apiClient.request(endpoints.conversationMembers(groupId));
    return parseGroupMembers(raw).map((m) => m.username);
  } catch {
    return [];
  }
}

/**
 * 순수 처리부 — 테스트가 소켓 없이 직접 부른다.
 *
 * @returns 실제로 다시 뿌렸으면 true.
 */
export async function handleGroupKAuthorRequestSignal(
  signal: WsSignalEvent,
  currentUserId: string,
  now: number = Date.now(),
): Promise<boolean> {
  if (signal.signal_type !== GROUP_KAUTHOR_REQUEST_SIGNAL) return false;
  const groupId = signalConversationId(signal);
  if (typeof groupId !== 'string' || !groupId.startsWith('sg_')) return false;
  if (currentUserId === '') return false;
  // 내 요청이 되돌아온 것 — 내 키는 내가 가지고 있다.
  if (signal.sender !== undefined && signal.sender === currentUserId) return false;
  const requester =
    typeof signal.sender === 'string' && signal.sender !== '' ? signal.sender : null;

  // 요청한 사람이 기다리는 작성자를 적어 보냈으면 그 사람들만 답한다. 안 적었으면(옛 앱 ·
  // 목록 모름) 예전처럼 모두가 답한다.
  const authors = (signal as { authors?: unknown }).authors;
  if (Array.isArray(authors) && authors.length > 0 && !authors.includes(currentUserId)) {
    return false;
  }
  const at = requestTimeMs(signal);
  if (at !== null && now - at > STALE_REQUEST_MS) return false; // 재접속 때 재생된 묵은 요청.

  const dedupKey = `${groupId}:${requester ?? '*'}`;
  const last = relayedAt.get(dedupKey);
  if (last !== undefined && now - last < RELAY_DEDUP_WINDOW_MS) return false;
  // 기다리기(멤버 목록 조회) **전에** 자리를 잡는다 — 같은 순간 몰려온 재생 요청들이 모두 이
  // 검사를 통과해 모듈이 같은 일을 여러 번 하던 것(2026-10-21 · 출시 전 점검).
  relayedAt.set(dedupKey, now);

  // 잠금을 켠 방인데 내가 그 방 화면에 없으면 답하지 않는다 — 답하면 잠금이 풀린다.
  if (!mayRelayGroupKAuthorNow(groupId)) return false;
  const identityProvider = useCryptoStore.getState().identityProvider;
  if (identityProvider === null) {
    relayedAt.delete(dedupKey);
    return false;
  }
  const members = await membersOf(groupId, requester);
  if (!members.includes(currentUserId)) return false; // 이 방 멤버가 아니다.
  if (requester !== null && !members.includes(requester)) return false; // 멤버가 아닌 요청.

  const ok = await sealAndRelayKAuthor(
    getGroupSecretModuleClient(),
    groupId,
    currentUserId,
    requester !== null ? [currentUserId, requester] : members,
    identityProvider,
  );
  if (!ok) relayedAt.delete(dedupKey); // 모듈 미배선 등 — 다음 요청에 다시 시도한다.
  console.warn(
    `[P2-E] K_author 재배포 요청 수신 · ${ok ? '재배포 완료' : '재배포 실패'} · gid=${groupId}`,
  );
  return ok;
}

/** 인증 셸에서 한 번 마운트. `useGkekRequestHandler` 와 같은 수명. */
export function useGroupKAuthorRequestHandler(currentUserId: string): void {
  useEffect(() => {
    const off = chatSocket.onType('signal', (event) => {
      void handleGroupKAuthorRequestSignal(event as WsSignalEvent, currentUserId);
    });
    return off;
  }, [currentUserId]);
}
