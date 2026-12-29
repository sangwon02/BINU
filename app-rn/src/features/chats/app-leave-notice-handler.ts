/**
 * "OOO님이 나갔습니다" 를 **받아서 방 안에 남기는** 앱 레벨 핸들러.
 *
 * `app-blast-handler` 와 같은 자리(인증 셸)에 마운트된다. 방 화면이 열려 있든 아니든
 * 신호를 받아야 하기 때문이다 — 나중에 그 방에 들어가면 줄이 이미 있어야 한다.
 *
 * ## 왜 스레드 안에서 구독하지 않는가
 *
 * 살아 있는 스레드 두 곳(비밀 1:1 · 비밀 그룹)은 signal 프레임을 구독하지만 자기 방으로
 * 먼저 거른다. 비밀 1:1 스레드는 `room !== peerUserId` 로 버리는데 나감 신호의 축은
 * 방 id(`sd_…`)라 절대 통과하지 못한다. 게다가 방을 안 열고 있으면 아무도 못 받는다.
 *
 * ## 이름
 *
 * 나간 사람이 실은 자기 표시명을 신호에 실어 보낸다(`leave-notice-signal.ts`). 받는 쪽이
 * 그를 목록에서 못 찾는 경우가 흔하기 때문이다(친구가 아니거나 멤버 행이 먼저 지워짐).
 * 그게 없을 때만 친구 캐시 → 앱 공용 저장소(`knownNickname` — 단톡 명부 · 프로필 조회에서
 * 마지막으로 본 이름)로 폴백하고, 그것도 없으면 아이디를 쓴다 — 아이디는 서버
 * 생성 난수라 사람이 못 읽으니 **최후의 수단**이다.
 */

import { useEffect } from 'react';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { parseGroupMembers } from '@/api/hooks/useGroups';
import type { WsSignalEvent } from '@/api/ws/events';
import { chatSocket } from '@/api/ws/socket-client';
import { queryClient } from '@/lib/query-client';
import type { FriendSummary } from '@/api/schemas/friends';
import { knownNickname } from '@/features/friends/user-avatar-store';

import { GROUP_STATE_CHANGED_SIGNAL, sendGroupStateChanged } from './group-state-changed-signal';
import { addMemberToGroupState, removeMemberFromGroupState } from './group-membership-reconcile';
import { groupPayloadQueryKey, groupStateQueryKey } from './use-group-info';
import { ROOM_INVITE_SIGNAL } from './invite-notice-signal';
import { ROOM_LEAVE_SIGNAL } from './leave-notice-signal';
import { useNormalGroupStore } from './normal-group-store-instance';
import { useSecretGroupMessageStore } from './secret-group-message-store-instance';
import { useNormalSignalMessageStore } from './normal-signal-message-store-instance';
import { useSecretSignalMessageStore } from './secret-signal-message-store-instance';
import { signalConversationId } from './signal-axis';
import { forgetSkdmDelivery } from './skdm-delivery-tracker';
import {
  inviteNoticeText,
  leaveNoticeText,
  type SystemNotice,
  UNKNOWN_NOTICE_USER,
  useSystemNoticeStore,
} from './system-notice-store';

/**
 * 친구 캐시에서 표시명을 찾는다. 훅이 아니라 순수 함수여야 한다 — 이 핸들러는 React
 * 밖에서 돈다. 캐시 키가 바뀌면 조용히 못 찾고 아이디로 떨어지므로, 못 찾는 것 자체는
 * 치명적이지 않다.
 */
function nicknameFromFriendCache(userId: string): string | null {
  const lists = queryClient.getQueriesData<FriendSummary[]>({ queryKey: ['friends'] });
  for (const [, rows] of lists) {
    if (!Array.isArray(rows)) continue;
    const hit = rows.find((r) => r.username === userId);
    const nick = hit?.nickname?.trim();
    if (nick !== undefined && nick !== '') return nick;
  }
  return null;
}

/**
 * 신호에 표시명이 없을 때의 이름 — 친구 캐시 → 앱 공용 저장소 → 아이디.
 *
 * 친구가 아닌 단톡 멤버는 친구 캐시에 없다. 그래도 그 방 명부(`useRoomDisplayName` 이 남긴
 * 값)나 아바타 조회로 이름을 이미 본 적이 있으면 그것을 쓴다 — 예전엔 곧장 아이디로 떨어졌다.
 */
function fallbackNoticeName(userId: string): string {
  if (userId === '') return UNKNOWN_NOTICE_USER;
  return nicknameFromFriendCache(userId) ?? knownNickname(userId) ?? userId;
}

/**
 * 이 방의 멤버 명부를 다시 받게 한다 — 열려 있는 방만 바로 다시 받는다.
 *
 * 명부(`groupKeys.members`)는 이 기기의 초대 · 강퇴 · 나가기에서만 무효화돼, 남이 나가거나
 * 들어오면 방을 다시 열 때까지 옛 구성이었다. 키를 직접 적는 이유: `useGroups` 를 mock 하는
 * 테스트 스위트가 많아 `groupKeys` 를 끌어오면 그 스위트들이 이 핸들러에서 깨진다.
 */
function refetchGroupMembers(roomId: string): void {
  void queryClient.invalidateQueries({
    queryKey: ['group', 'members', roomId],
    refetchType: 'active',
  });
}

export interface LeaveNoticeDeps {
  /** 지금 로그인한 사용자. 내가 나간 것은 내 화면에 안 띄운다. */
  currentUserId: string;
  now?: () => number;
  /**
   * 이 방에서 **이미 아는 가장 최신 메시지의 id**. 알림이 붙을 앵커다.
   * 메시지가 없으면 null. 테스트 주입용 seam이며 기본은 로컬 저장소에서 읽는다.
   */
  newestMessageTs?: (roomId: string) => number | null;
  /**
   * 내가 이 방에 (다시) 들어온 **서버 시각**(ms). 주면, 재생된 옛 신호 중 그보다 앞선 사건은
   * 줄을 그리지 않는다 — 다시 초대된 사람의 방 맨 위에 들어오기 전 사건(남의 나감 · 초대)이
   * 몰려 생기던 것(2026-10-21 · 2차 QA). 앱에서는 서버 멤버 목록의 `joined_at` 이다.
   */
  joinedAtOf?: (roomId: string) => Promise<number | null>;
  /**
   * 방장 기기의 정본 보정(`removeMemberFromGroupState` · `addMemberToGroupState`)이 **실패**했다.
   * 앱은 이 신호를 다시 처리할 수 있게 "이미 처리한 재생" 기록에서 뺀다 — 다음 재접속 재생이
   * 예전처럼 다시 시도한다(`useLeaveNoticeHandler`).
   */
  onReconcileFailed?: () => void;
}

/**
 * 줄을 남긴다 — 단, **재생된** 신호가 내가 이 방에 들어오기 전 사건이면 그리지 않는다.
 * 사건 처리(정본 보정 · 키 배포 기록)는 호출부가 이미 했다. 여기서는 화면 줄만 가른다.
 */
function addNoticeUnlessBeforeMyJoin(
  roomId: string,
  signal: WsSignalEvent,
  deps: LeaveNoticeDeps,
  notice: SystemNotice,
): void {
  const at = signalEventTimeMs(signal);
  const now = (deps.now ?? Date.now)();
  const replayed = at !== null && now - at > NOTICE_REPLAY_AFTER_MS;
  const add = () => useSystemNoticeStore.getState().add(roomId, notice);
  if (!replayed || at === null || deps.joinedAtOf === undefined) {
    add();
    return;
  }
  void deps
    .joinedAtOf(roomId)
    .then((joinedAt) => {
      // 내가 들어오기 전 사건. 나를 들인 초대 신호는 joined_at 과 거의 같은 시각이라 여유를 둔다.
      if (joinedAt !== null && at < joinedAt - JOIN_GRACE_MS) return;
      add();
    })
    .catch(add);
}

const JOIN_GRACE_MS = 5_000;

/** `joinedAtOf` 의 앱 구현 — 서버 멤버 목록의 내 `joined_at` (방별 1분 캐시). */
const joinedAtCache = new Map<string, { at: number; value: Promise<number | null> }>();
function myJoinedAtFromServer(currentUserId: string): (roomId: string) => Promise<number | null> {
  return (roomId) => {
    const hit = joinedAtCache.get(roomId);
    if (hit !== undefined && Date.now() - hit.at < 60_000) return hit.value;
    const value = apiClient
      .request(endpoints.conversationMembers(roomId))
      .then((raw) => {
        const mine = parseGroupMembers(raw).find((m) => m.username === currentUserId)?.joined_at;
        if (typeof mine !== 'string' || mine === '') return null;
        const ms = Date.parse(mine.replace(/(\.\d{3})\d+/, '$1'));
        return Number.isFinite(ms) ? ms : null;
      })
      .catch(() => null);
    joinedAtCache.set(roomId, { at: Date.now(), value });
    return value;
  };
}

/**
 * 서버가 신호에 찍은 **사건 시각**(ms). 큐에서 재생된 신호는 원래 시각(`created_at`)을
 * 싣고 온다(server `messaging.py` 재생 경로의 `ts=row.created_at`). 없거나 못 읽으면 null.
 */
export function signalEventTimeMs(signal: WsSignalEvent): number | null {
  const raw = (signal as { ts?: unknown }).ts;
  if (typeof raw !== 'string' || raw === '') return null;
  // 서버는 마이크로초(6자리)까지 찍는다 — 3자리만 남겨야 어느 엔진에서든 읽힌다.
  const ms = Date.parse(raw.replace(/(\.\d{3})\d+/, '$1'));
  return Number.isFinite(ms) ? ms : null;
}

/** 사건 시각이 이보다 오래됐으면 **재생**(재접속 · 앱 재시작)으로 본다. */
export const NOTICE_REPLAY_AFTER_MS = 30_000;

/** 배열에서 가장 최신(timestamp 최대) 행의 messageId. 비어 있으면 null. */
/**
 * 이 방의 가장 최신 메시지 id.
 *
 * ⚠️ 회귀 (2026-08-19): 동률(같은 timestamp)에서 **화면과 다른 것을 골랐다.** 여기는
 * `>=` 라 배열에서 뒤에 있는 것이 이겼고, 스레드의 `sortByTs` 는 동률이면
 * **messageId 사전순**으로 정렬한다. 같은 초에 메시지가 여러 개면(연속 전송에서는
 * 흔하다) 두 쪽이 서로 다른 것을 "마지막" 으로 보고, 앵커가 동률 무리의 한가운데
 * 박힌다 — 나감/초대 줄이 **맨 아래가 아니라 1~2개 위**에 떴다(제보).
 *
 * 그래서 정렬 규칙을 화면과 **글자 그대로 같게** 맞춘다: (timestamp, messageId) 최대.
 * 두 곳이 갈리면 증상은 "가끔 한두 칸 위" 라 재현도 설명도 어렵다.
 */
function newestTsOf(rows: { messageId: string; timestamp: number }[] | undefined): number | null {
  if (rows === undefined || rows.length === 0) return null;
  let newest: number | null = null;
  for (const r of rows) {
    if (newest === null || r.timestamp > newest) newest = r.timestamp;
  }
  return newest;
}

/**
 * 알림 줄의 정렬값 (2026-10-21).
 *
 * 방금 일어난 사건이면 예전 그대로 **지금 이 방의 마지막 메시지** 시각이다. 그런데 이 줄은
 * 메모리에만 있어서(`system-notice-store` 주석) 앱을 다시 켜면 사라지고, 서버가 재접속 때
 * 같은 신호를 **다시 보내** 줄이 되살아난다. 그때 "지금의 마지막 메시지" 를 쓰면 나간 뒤에
 * 오간 대화 **아래**로 떨어졌다 — 아직 메시지를 안 읽어 왔으면 아예 맨 아래(지금 시각)였다
 * (실기기: m4 → 나감 → m5 였는데 재시작 뒤 m5 아래).
 *
 * 그래서 사건이 오래됐으면(재생) **사건 시각 자체**를 쓴다 — 나중에 메시지가 들어와도 그
 * 사이에 선다. 예전엔 "사건 시각 이전의 마지막 메시지" 를 앵커로 썼는데, 오프라인에서 돌아와
 * 그 사이 메시지가 아직 안 들어왔으면 더 옛 메시지에 붙어, 나가기 직전 메시지가 줄 **아래**로
 * 들어왔다(2026-10-21 · 2차 QA).
 */
function noticeSortTs(roomId: string, signal: WsSignalEvent, deps: LeaveNoticeDeps): number {
  const now = (deps.now ?? Date.now)();
  const eventAt = signalEventTimeMs(signal);
  if (eventAt !== null && now - eventAt > NOTICE_REPLAY_AFTER_MS) return eventAt;
  const readNewest = deps.newestMessageTs ?? newestMessageTsFromStores;
  return readNewest(roomId) ?? now;
}

/**
 * 강퇴한 **방장 자신의 화면**에 "OOO님이 내보내졌습니다" 를 남긴다 (2026-10-21).
 *
 * 강퇴 알림은 방 축 신호로 남은 멤버에게 가는데, 수신 핸들러는 **내가 보낸 신호를 무시**
 * 한다(`handleLeaveNoticeSignal`). 그래서 방장만 그 줄을 못 봤다(실기기: 다른 멤버 화면에는
 * 있는데 방장 화면에는 없음). 초대한 사람이 자기 화면에 직접 남기는 것과 같은 방식으로,
 * 강퇴가 **성공한 뒤에** 직접 남긴다.
 */
export function recordOwnKickNotice(
  roomId: string,
  input: { displayName: string; targetUsername: string },
  now: () => number = Date.now,
): void {
  // 서버는 보낸 사람에게 이 신호를 돌려주지 않는다 — 앱을 다시 켜도 남도록 저장한다.
  const at = now();
  useSystemNoticeStore.getState().addOwn(roomId, {
    text: leaveNoticeText({ displayName: input.displayName, kicked: true }),
    ts: at,
    sortTs: newestMessageTsFromStores(roomId) ?? at,
    byUserId: input.targetUsername,
    // 이번 강퇴 한 번의 id — 없으면 "같은 사람의 같은 문장" 으로 중복 판정돼, 같은 사람을
    // 두 번째로 내보냈을 때 줄이 안 생겼다(2026-10-21 · 2차 QA: 앞선 강퇴 줄이 저장돼 있었다).
    eventId: `own-kick:${input.targetUsername}:${String(at)}`,
  });
}

/**
 * 이 방의 가장 최신 메시지 id. 없으면 null.
 *
 * 1:1·그룹 네 저장소를 모두 본다 — 방 종류를 여기서 판정하지 않기 위해서다.
 * 저장소의 배열은 오래된 순이라 마지막 원소가 가장 최신이다.
 *
 * ⚠️ 예전에는 **1:1 저장소 두 개만** 봤다 (2026-08-16 감사). 그룹 메시지는
 * `messagesByConversation` 이 아니라 `messagesByGroup` 에 산다. 그래서 그룹에서는
 * 앵커가 **항상 null** 이었고, `SystemNoticeStrip` 의 `isBottom` 가지로 떨어져
 * "OOO님이 나갔습니다" 가 대화 **맨 아래에 영구히 박혔다** — 새 메시지가 쌓여도
 * 그 줄이 계속 마지막 자리를 차지했다.
 *
 * ⚠️ 그때 `useNormalGroupStore` **하나만** 더했고, 주석에 "비밀 그룹도 같은 store
 * 를 쓴다" 고 적었다. 틀렸다 — 비밀 그룹은 `useSecretGroupMessageStore` 라는
 * **별도 인스턴스**를 쓴다(`use-normal-group.ts` 의
 * `deps.secretGroup?.messageStore ?? useNormalGroupStore` 스왑). 그래서 같은 증상이
 * 비밀 그룹에만 그대로 남았다 (2026-08-18 제보: "채팅 하나 보내면 위로 올라가게").
 * 두 팩토리가 같은 shape 이라 코드가 똑같이 생겼을 뿐, **인스턴스가 다르면 Map 도
 * 다르다.**
 */
function newestMessageTsFromStores(roomId: string): number | null {
  for (const store of [useSecretSignalMessageStore, useNormalSignalMessageStore]) {
    const found = newestTsOf(store.getState().messagesByConversation.get(roomId));
    if (found !== null) return found;
  }
  // 그룹 축 — 일반/비밀이 **서로 다른 인스턴스**다. 방 종류를 여기서 판정하지 않고
  // 둘 다 본다(1:1 두 개를 그렇게 하는 것과 같은 이유).
  for (const store of [useNormalGroupStore, useSecretGroupMessageStore]) {
    const found = newestTsOf(store.getState().messagesByGroup.get(roomId));
    if (found !== null) return found;
  }
  return null;
}

/**
 * 순수 판정 + 저장. 테스트가 이 함수를 직접 부른다(소켓/React 없이).
 *
 * @returns 알림을 남겼으면 true.
 */
export function handleLeaveNoticeSignal(signal: WsSignalEvent, deps: LeaveNoticeDeps): boolean {
  if (signal.signal_type !== ROOM_LEAVE_SIGNAL) return false;

  const roomId = signalConversationId(signal);
  if (typeof roomId !== 'string' || roomId === '') return false;

  // ⚠️ 서버는 요청의 `payload` 를 **최상위로 펼쳐서** 중계한다
  // (messaging.py `_evt("signal", ..., **(extra_payload or {}))`). 그래서 받는 쪽에서는
  // `room_id` · `display_name` · `kicked` 가 전부 최상위에 있다 — `payload.room_id` 로
  // 찾으면 영원히 못 찾는다. `payload` 도 함께 보는 건 옛 프레임/직접 호출 대비 방어다.
  const flat = signal as unknown as Record<string, unknown>;
  const nested = (signal as { payload?: Record<string, unknown> }).payload ?? {};
  const field = (key: string): unknown => flat[key] ?? nested[key];
  const sender = signal.sender ?? signal.peer_user_id ?? '';

  // **떠나는 당사자**. 자진 나가기면 발신자와 같지만, 강퇴는 방장이 보내고 떠나는
  // 사람은 따로다. 옛 프레임에는 이 필드가 없으므로 발신자로 폴백한다.
  const rawTarget = field('target_username');
  const target =
    typeof rawTarget === 'string' && rawTarget.trim() !== '' ? rawTarget.trim() : sender;

  // 내가 보낸 신호가 되돌아온 경우 — 내 화면에 "내가 나갔습니다" 를 띄우지 않는다.
  if (sender !== '' && sender === deps.currentUserId) return false;
  // 강퇴 당사자 본인도 방 축 릴레이로 이 신호를 받는다. 자기 이름의 3인칭 줄을
  // 자기 화면에 띄우지 않는다 (2026-08-16) — 당사자에게는 별도의 퇴장 처리
  // (`use-exit-on-blast`) 가 이미 붙어 있다.
  if (target !== '' && target === deps.currentUserId) return false;

  const raw = field('display_name');
  const declared = typeof raw === 'string' ? raw.trim() : '';
  const displayName = declared !== '' ? declared : fallbackNoticeName(target);

  // 이번 나감 한 번의 id (`leave-notice-signal`). 같은 사람이 다시 나간 것과 같은 신호의
  // 재생을 가른다 — 없으면(옛 프레임) 예전처럼 사람 기준으로 한 번만 남는다.
  const rawEventId = field('event_id');
  const eventId =
    typeof rawEventId === 'string' && rawEventId.trim() !== '' ? rawEventId.trim() : undefined;

  // 자리는 **마지막 메시지의 timestamp** 를 물려받아 정한다 (2026-09-27).
  //
  // 수신 시각(`Date.now()`)을 그대로 쓰면 메시지 시각(보낸 기기가 찍은 값)과 출처가
  // 달라 어긋난다. 마지막 메시지의 값을 그대로 쓰면 **모든 정렬값이 같은 출처**가
  // 되어 시계 차와 무관해진다. 메시지가 없으면 수신 시각으로 떨어진다. 재생된 신호는
  // 사건 시각 기준으로 자리를 잡는다(`noticeSortTs`).
  const sortTs = noticeSortTs(roomId, signal, deps);

  // ⚠️ release 에서도 남긴다. "왜 나갔다는 줄이 계속 뜨지" 를 추적할 유일한 단서다 —
  // 신호가 몇 번 오는지, 어느 방·누구인지가 안 보이면 원인을 가릴 수 없다.
  console.warn(
    `[leave-notice] 수신 · room=${roomId} · from=${sender} · target=${target} · event=${eventId ?? '-'} · sortTs=${String(sortTs)}`,
  );
  // 헤더의 "N명" 의 정본은 봉인 GroupState 다. 그런데 그 blob 은 **방장 키로
  // 서명**되므로 일반 멤버는 나가면서 자기를 뺄 수 없다 — `leaveNormalGroup` 의
  // 갱신 블록은 통째로 `ownerPriv !== null` 안에 있다. 그래서 일반 멤버가 나가면
  // 아무도 정본을 안 고쳤고 인원수가 개설 시점에 고정됐다.
  //
  // 나감 신호는 방 축이라 **방장에게도 온다.** 서명 키를 가진 사람이 여기서 대신
  // 반영한다. 방장이 아닌 기기에서는 조용히 no-op 이다.
  void removeMemberFromGroupState(roomId, target, Date.now, signalEventTimeMs(signal)).then(
    (result) => {
      if (result.reason === 'failed') deps.onReconcileFailed?.();
      if (result.updated) {
        // 방장이 방금 고쳤다 — 자기 화면도 다시 받아야 한다.
        refetchGroupState(roomId);
        // 그리고 **남은 사람들에게 알린다.** 이게 없으면 아래 즉시 무효화가 방장의
        // PUT 보다 먼저 끝나 모두가 옛 값을 다시 캐시한다(2026-08-19 로그: 신호
        // 수신 22:57:10.121 → 정본 갱신 22:57:10.398, 0.28초 차).
        sendGroupStateChanged(roomId);
      }
    },
  );

  // 목록 인원수("· N")도 다시 읽는다 (2026-10-20). 예전엔 정본만 다시 받아 방 헤더만
  // 줄고 목록은 그 방을 한 번 열 때까지 옛 숫자였다. 서버도 멤버 삭제 커밋 뒤 목록 갱신
  // 신호를 보내지만(`notify_conversation_list_changed`), 그 신호가 없는 서버에서도 맞게.
  void queryClient.invalidateQueries({ queryKey: ['conversations'] });
  // 방 멤버 명부도 — 나간 사람이 열려 있는 방의 명부에 남지 않게. 그 사람의 옛 메시지 이름은
  // 명부에서 빠져도 앱 공용 저장소에 남은 이름으로 그린다(`useRoomDisplayName`).
  refetchGroupMembers(roomId);

  // 나감을 알게 된 이 자리에서도 한 번 무효화한다 — 내가 방장이 아니고, 방장이
  // 이미 고쳐 둔 정본을 내가 아직 안 받았을 수도 있다. (봉인 blob 과 복호 결과가
  // 각각 캐시되므로 둘 다 지운다.)
  //
  // ⚠️ 이 한 번만으로는 부족하다. 대부분의 경우 이 시점은 방장이 PUT 하기 **전**이라
  // 옛 값을 다시 받아 캐시한다 — 그래서 위 `sendGroupStateChanged` 가 필요하다.
  refetchGroupState(roomId);

  // 나간 사람에게는 내 sender key 를 **다시 줘야 한다.**
  //
  // 나간 쪽은 로컬 상태를 지우므로, 다시 초대되면 내 SKDM 을 처음부터 받아야 한다.
  // 그런데 "이미 보낸 상대" 기록에 남아 있으면 다음 발신 때 건너뛰어, 재입장자가
  // **자기 말은 보내지는데 남의 말은 하나도 못 보는** 상태가 된다 (2026-09-27 에뮬
  // 3대 실측: 재입장 후 `UnknownSender 보류 등록 · sender=u69ffpd60d4i4`).
  //
  // 이 신호는 남은 멤버 모두의 기기에 오므로, 각자 자기 기록에서 지우면 된다.
  forgetSkdmDelivery(roomId, target);

  // 로컬 멤버 목록에서도 뺀다.
  //
  // ⚠️ 이 목록에는 **줄이는 경로가 없었다** — writer 세 곳이 전부 append 다. 예전에는
  // `memberIds` 가 우선순위 체인이라 서버 출처가 이 낡은 값을 가렸는데, 합집합으로
  // 바꾼 뒤로는 가리지 않는다. 그대로 두면 나간 사람이 **영원히 fan-out 대상**으로
  // 남고, 바로 위에서 `known` 을 지웠으므로 **매 발신마다 SKDM 재배포까지** 시도한다.
  //
  // 자기 자신은 절대 지우지 않는다. 목록이 비면 `use-group-session-bootstrap` 의
  // `memberIds.length > 0` early-return 이 풀려 sync 가 다시 돌면서 옛 값을 덮어쓴다.
  void (async () => {
    try {
      const store = useNormalGroupStore.getState();
      const summary = store.groupSummaries.find((g) => g.groupId === roomId);
      if (summary === undefined) return;
      if (!summary.memberIds.includes(target)) return;
      const next = summary.memberIds.filter((id) => id !== target);
      if (next.length === 0) return;
      await store.upsertGroupMeta({
        groupId: roomId,
        groupName: summary.groupName,
        ownerId: summary.ownerId,
        memberIds: next,
      });
    } catch {
      // best-effort — 실패해도 서버 출처가 정본이다.
    }
  })();

  addNoticeUnlessBeforeMyJoin(roomId, signal, deps, {
    text: leaveNoticeText({ displayName, kicked: field('kicked') === true }),
    ts: (deps.now ?? Date.now)(),
    sortTs,
    // 이 사람이 다시 말을 걸면 줄을 거둔다 — 돌아온 상대의 "나갔습니다" 가 대화
    // 한가운데 박혀 남는 것을 막는다.
    //
    // ⚠️ **떠난 사람**이어야 한다. 예전엔 `sender` 를 저장해서, 강퇴에서는 방장이
    // 여기 들어갔다 — 방장이 한마디 하면 "OOO님이 내보내졌습니다" 가 지워졌다.
    byUserId: target !== '' ? target : null,
    ...(eventId !== undefined && { eventId }),
  });
  return true;
}

/**
 * "OOO님이 초대되었습니다" 를 방에 남긴다. 나감 줄과 **같은 store · 같은 앵커 규칙**을
 * 쓴다 — 두 사건이 같은 대화 흐름에 나란히 놓여야 하기 때문이다.
 *
 * 나감과 다른 점 하나: **발신자 자신도 걸러내지 않는다.** 초대한 사람은 그 방에 그대로
 * 있고, 자기가 부른 사람이 들어왔다는 줄은 봐야 한다. (나감은 내가 그 방을 떠나므로
 * 내 화면에 띄울 이유가 없다.)
 *
 * @returns 알림을 남겼으면 true.
 */
export function handleInviteNoticeSignal(signal: WsSignalEvent, deps: LeaveNoticeDeps): boolean {
  if (signal.signal_type !== ROOM_INVITE_SIGNAL) return false;

  const roomId = signalConversationId(signal);
  if (typeof roomId !== 'string' || roomId === '') return false;

  // 서버는 payload 를 최상위로 펼쳐 중계한다 — 나감 신호와 같은 규율.
  const flat = signal as unknown as Record<string, unknown>;
  const nested = (signal as { payload?: Record<string, unknown> }).payload ?? {};
  const field = (key: string): unknown => flat[key] ?? nested[key];

  const rawTarget = field('target_username');
  const invitee = typeof rawTarget === 'string' ? rawTarget.trim() : '';
  // 초대된 사람 본인에게는 "내가 초대되었습니다" 를 띄우지 않는다 — 자기 이름의
  // 3인칭 줄은 강퇴에서 이미 문제가 됐던 형태다.
  if (invitee !== '' && invitee === deps.currentUserId) return false;
  // 초대한 본인의 신호가 되돌아온 것 — 이미 로컬에서 남겼으므로 무시한다.
  // (스토어 중복 제거는 ±3초 창이라 늦게 돌아온 echo 를 못 걸러 두 줄이 된다.)
  const sender = signal.sender ?? '';
  if (sender !== '' && sender === deps.currentUserId) return false;

  const raw = field('display_name');
  const declared = typeof raw === 'string' ? raw.trim() : '';
  const displayName = declared !== '' ? declared : fallbackNoticeName(invitee);

  // 방장이 아닌 사람이 초대했을 수 있다 (2026-10-21 · 일반 단톡은 멤버 누구나 · 비밀 단톡은
  // 부방장). 봉인 GroupState 는 방장 키로만 고칠 수 있으니 방장 기기가 여기서 대신 넣는다
  // — 나감의 `removeMemberFromGroupState` 와 같은 자리 · 같은 규율. 방장이 아니면 no-op.
  if (invitee !== '') {
    void addMemberToGroupState(roomId, invitee, sender).then((result) => {
      if (result.reason === 'failed') deps.onReconcileFailed?.();
      if (result.updated) {
        refetchGroupState(roomId);
        sendGroupStateChanged(roomId);
      }
    });
  }

  // 새 멤버가 생겼다 — 봉인 GroupState 와 목록(인원수 "· N")을 다시 받는다.
  void queryClient.invalidateQueries({ queryKey: groupStateQueryKey(roomId) });
  void queryClient.invalidateQueries({ queryKey: groupPayloadQueryKey(roomId) });
  void queryClient.invalidateQueries({ queryKey: ['conversations'] });
  // 방 멤버 명부도 — 방을 연 채로 있으면 새 멤버의 메시지 이름이 아이디로 보였다.
  refetchGroupMembers(roomId);

  const sortTs = noticeSortTs(roomId, signal, deps);
  const eventAt = signalEventTimeMs(signal);
  console.warn(
    `[invite-notice] 수신 · room=${roomId} · invitee=${invitee} · sortTs=${String(sortTs)}`,
  );
  addNoticeUnlessBeforeMyJoin(roomId, signal, deps, {
    text: inviteNoticeText({ displayName }),
    ts: (deps.now ?? Date.now)(),
    sortTs,
    // 나감 줄과 달리 "돌아오면 거둔다" 규칙을 걸지 않는다 — 초대는 그 사람이 말을
    // 한다고 취소되는 사건이 아니다.
    byUserId: null,
    // 재접속 재생으로 같은 줄이 쌓이지 않게 서버 사건 시각으로 가른다 (`SystemNotice.eventAt`).
    ...(eventAt !== null && { eventAt }),
  });
  return true;
}

/**
 * 봉인 GroupState 두 캐시(원본 · 복호 결과)를 함께 무효화한다.
 *
 * 헤더의 "N명" 과 안읽음 인원(`expectedReaders = members.length - 1`)이 **같은 값**에서
 * 나오므로, 멤버가 바뀌는 모든 자리가 이 하나를 불러야 한다. 강퇴 화면도 같은 것을 쓴다.
 */
export function refetchGroupState(roomId: string): void {
  void queryClient.invalidateQueries({ queryKey: groupStateQueryKey(roomId) });
  void queryClient.invalidateQueries({ queryKey: groupPayloadQueryKey(roomId) });
}

/**
 * 방장이 "정본을 고쳤다" 고 알려 온 것 — 받은 사람은 다시 받아온다.
 *
 * ⚠️ 이 신호가 없던 동안 헤더 인원수와 안읽음 "1" 이 **방장 화면에서만** 맞았다.
 * 나감 신호를 받은 모든 기기가 그 자리에서 정본을 다시 받는데, 그 시점은 방장이
 * PUT 하기 전이라 옛 값을 그대로 다시 캐시했다. 방장만 자기 갱신 성공 직후 한 번 더
 * 받아오는 분기를 타서 맞았던 것이다 (제보: "방장은 1이 지워졌는데 다른 사람은 아니다").
 *
 * @returns 처리했으면 true.
 */
export function handleGroupStateChangedSignal(signal: WsSignalEvent): boolean {
  if (signal.signal_type !== GROUP_STATE_CHANGED_SIGNAL) return false;
  const roomId = signalConversationId(signal);
  if (typeof roomId !== 'string' || roomId === '') return false;
  console.warn(`[group-state] 정본 변경 통보 수신 · room=${roomId} · 다시 받아온다`);
  refetchGroupState(roomId);
  // 방장 위임처럼 **서버 역할**이 바뀌는 변화도 이 통보를 탄다. 그 값(owner_username ·
  // my_role)은 봉인 GroupState 가 아니라 `GET /conversations` 에서 오므로 함께
  // 다시 받아야 한다 — 안 그러면 남은 사람들이 방을 다시 열기 전까지 옛 방장을 본다.
  void queryClient.invalidateQueries({ queryKey: ['conversations'] });
  return true;
}

/**
 * 이번 실행에서 이미 처리한 **재생** 신호 (2026-10-24 · QA 10/23).
 *
 * 서버는 방 축 신호(나감 · 초대 · 정본 변경)를 큐에 30일 두고 `/ws` 에 다시 붙을 때마다 전부
 * 다시 보낸다 — WS push 는 배달 확정을 찍지 않고, 확정 경로(`GET /conversations/{id}/pending`)는
 * 단톡 스레드가 쓰지 않는다(server `messaging.py` `_flush_outbound_queue`). 알림 줄은 메모리에만
 * 있어 앱을 다시 켰을 때 바로 이 재생으로 되살아나므로(`system-notice-store` 머리말) 서버에서
 * 지우지 않는다. 대신 **같은 실행 안에서 같은 행이 또 오면** 아무것도 하지 않는다 — 10/23 실측:
 * 재접속할 때마다 이틀 전 나감 · 초대 10건과 정본 변경 12건이 다시 와서 정본 · 목록을 매번 20번
 * 넘게 다시 받았다. 그 행은 이번 실행에서 이미 한 번 반영했다(정본 다시 받기 · 줄 · 보정).
 *
 * 같은 행인지는 서버가 찍은 시각(`ts` — 재생은 큐 행의 `created_at` 을 매번 그대로 싣는다)과
 * 사건을 가르는 필드로 본다. 새 사건은 새 행이라 시각이 다르다. `ts` 가 없으면 예전처럼 처리한다.
 * 방장 기기의 정본 보정이 실패한 신호는 기록에서 빼서 다음 재생이 다시 시도하게 한다.
 */
const handledReplays = new Set<string>();
/** 기억하는 신호 수 상한 — 넘으면 오래된 것부터 잊는다(잊은 것은 예전처럼 한 번 더 처리될 뿐). */
const HANDLED_REPLAY_LIMIT = 2_000;

function replayKeyOf(signal: WsSignalEvent, currentUserId: string): string | null {
  const type = signal.signal_type;
  if (
    type !== ROOM_LEAVE_SIGNAL &&
    type !== ROOM_INVITE_SIGNAL &&
    type !== GROUP_STATE_CHANGED_SIGNAL
  ) {
    return null;
  }
  const flat = signal as unknown as Record<string, unknown>;
  const text = (key: string): string => {
    const v = flat[key];
    return typeof v === 'string' ? v : '';
  };
  const ts = text('ts');
  if (ts === '') return null;
  return [
    currentUserId,
    type,
    signalConversationId(signal) ?? '',
    signal.sender ?? '',
    ts,
    text('event_id'),
    text('target_username'),
  ].join('|');
}

function rememberReplay(key: string): void {
  handledReplays.add(key);
  if (handledReplays.size > HANDLED_REPLAY_LIMIT) {
    const oldest = handledReplays.values().next().value;
    if (oldest !== undefined) handledReplays.delete(oldest);
  }
}

/** 테스트 격리용. */
export function __resetHandledSignalReplays(): void {
  handledReplays.clear();
}

/** 인증 셸에서 한 번 마운트. `useAppBlastPurge` 와 같은 수명. */
export function useLeaveNoticeHandler(currentUserId: string): void {
  useEffect(() => {
    const off = chatSocket.onType('signal', (event) => {
      const ev = event as WsSignalEvent;
      const replayKey = replayKeyOf(ev, currentUserId);
      if (replayKey !== null) {
        if (handledReplays.has(replayKey)) return;
        rememberReplay(replayKey);
      }
      const deps: LeaveNoticeDeps = {
        currentUserId,
        joinedAtOf: myJoinedAtFromServer(currentUserId),
        onReconcileFailed: () => {
          if (replayKey !== null) handledReplays.delete(replayKey);
        },
      };
      handleLeaveNoticeSignal(ev, deps);
      handleInviteNoticeSignal(ev, deps);
      handleGroupStateChangedSignal(ev);
    });
    return off;
  }, [currentUserId]);
}
