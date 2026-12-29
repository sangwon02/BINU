import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { chatSocket } from '@/api/ws/socket-client';

/**
 * WS 이벤트 → 대화 목록 재조회. 어느 화면에 있든 살아 있어야 해서 `(app)/_layout` 에서
 * 한 번 마운트한다.
 *
 * ## 왜 필요한가
 *
 * 목록이 이미 실시간으로 갱신되는 경로는 둘 있다:
 *   - 새 메시지 → `chat-notifications` 가 unread 증가 + conversations invalidate
 *   - 친구 요청/수락 → `friend-realtime-sync` 가 friends 캐시 invalidate
 *
 * 비어 있던 건 **메시지가 아직 없는 방의 변화**다:
 *   - 상대가 나와 방을 만들었다 → 첫 메시지가 오기 전까지 내 목록엔 그 방이 없다.
 *     만든 쪽은 방에 들어가 보내고 있는데 받는 쪽엔 방 자체가 없어서, 당겨서
 *     새로고침해야 나타났다.
 *   - 비밀 단톡에 초대됐다 → 방 안 구독(현 `use-secret-group` — 당시의
 *     `use-secret-group-ws` 는 P2-E 에서 삭제됨)은 roomId 로 필터링하는 방 안
 *     전용이라, 목록 화면에 있으면 아무 일도 안 일어났다.
 *
 * ## 규율
 *
 * 여기서는 **invalidate 만** 한다. 캐시를 직접 조립하지 않는 이유는, 이 이벤트들이
 * 목록에 필요한 필드(제목 · 마지막 메시지 · 참여자)를 다 싣고 있지 않고, 싣게 만들면
 * 비밀방 내용이 서버 push 에 실리는 방향이 되기 때문이다. 신호는 "다시 읽어라" 까지만.
 *
 * 안읽음 배지는 `chat-notifications` 의 unread store 가 담당한다 — 여기서 같이 올리면
 * 같은 메시지를 두 번 세게 된다. 방 생성 자체는 안읽음을 만들지 않는다(빈 방에 배지가
 * 붙으면 열어도 지울 게 없다).
 */

export const CONVERSATION_LIST_EVENT_TYPES = [
  'conversation.created',
  'secret_group_invited',
  'secret_group_member_added',
  'secret_group_member_left',
  'secret_group_blast',
] as const;

/**
 * 재연결 신호. 소켓이 (다시) 열렸다는 것은 **네트워크가 돌아왔다**는 뜻이므로, 그
 * 순간 목록을 다시 읽는다.
 *
 * 이게 없으면 오프라인 동안 실패한 목록 쿼리가 그대로 굳는다 — React Query 의
 * `refetchOnReconnect` 는 `onlineManager` 가 온라인 전이를 알아야 도는데, 이 앱은
 * NetInfo 를 붙이지 않아 그 전이를 아무도 알려주지 않는다. 이미 재연결 백오프를
 * 도는 소켓이 그 역할을 대신한다(끊김 감지도 여기 한 곳에 모인다).
 */
const RECONNECT_EVENT_TYPE = 'ws_open';

/**
 * 단톡 멤버 명부(`groupKeys.members(roomId)` = `['group', 'members', roomId]`)의 접두.
 * `useGroups` 를 import 하지 않는 이유: 그 모듈을 mock 하는 테스트 스위트가 많다.
 */
const GROUP_MEMBERS_PREFIX = ['group', 'members'] as const;

/**
 * 명부도 다시 읽게 하는 이벤트 (2026-10-27).
 *
 * 명부 쿼리는 예전엔 **이 기기의 초대 · 강퇴 · 나가기**에서만 무효화됐다. 남이 바꾼 멤버
 * 구성은 방을 다시 열 때까지 반영되지 않아, 방을 연 사이 들어온 친구 아닌 멤버의 이름이
 * 내부 아이디로 보였다(`useRoomDisplayName`). 서버는 멤버 변경 커밋 뒤
 * `conversation.created` 를 보낸다(지금 붙어 있는 소켓에만) — 그래서 끊겨 있던 동안의
 * 변경은 재연결(`ws_open`)에서 따라잡는다.
 *
 * `refetchType: 'active'` — 지금 열려 있는 방(구독 중인 명부)만 바로 다시 받는다. 나머지는
 * 다음에 열 때 받는다.
 */
const GROUP_MEMBERS_REFRESH_EVENT_TYPES: readonly string[] = [
  'conversation.created',
  RECONNECT_EVENT_TYPE,
];

export function useRealtimeListSync(): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    chatSocket.connect();
    const invalidate = () => {
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
    };
    const invalidateWithMembers = () => {
      invalidate();
      void queryClient.invalidateQueries({
        queryKey: GROUP_MEMBERS_PREFIX,
        refetchType: 'active',
      });
    };
    const offs = [...CONVERSATION_LIST_EVENT_TYPES, RECONNECT_EVENT_TYPE].map((type) =>
      chatSocket.onType(
        type,
        GROUP_MEMBERS_REFRESH_EVENT_TYPES.includes(type) ? invalidateWithMembers : invalidate,
      ),
    );
    // ⚠️ 예전엔 여기서 `secret_group_member_left` 를 구독해 "OOO님이 나갔습니다" 를
    // 만들었다. 그런데 **서버가 그 이벤트를 한 번도 보낸 적이 없다**(서버 전 소스
    // grep 0건) — 즉 그룹조차 알림이 뜬 적이 없는 죽은 코드였다. 게다가 문구를
    // `frame.left_member`(=아이디)로 만들어서, 살아 있었다면 아이디가 서버 생성값이
    // 된 뒤로 "u19es7mlr8um4님이 나갔습니다" 가 떴을 자리다.
    //
    // 지금은 `app-leave-notice-handler` 가 실재하는 `signal`(room_leave) 프레임으로
    // 그 일을 한다. 나가는 쪽이 자기 표시명을 실어 보내므로 아이디가 노출되지 않는다.
    return () => {
      for (const off of offs) off();
    };
  }, [queryClient]);
}
