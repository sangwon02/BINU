import { usePathname } from 'expo-router';
import { useEffect, useState } from 'react';

import { useFriendRequests } from '@/api/hooks/useFriends';
import type { FriendRequest } from '@/api/schemas/friends';
import { useConnectSheetStore } from '@/features/module/connect-sheet-store';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import { useAuthStore } from '@/store/auth-store';

import {
  loadSeenContactRequests,
  markContactRequestSeen,
  reconcileSeenContactRequests,
} from './contact-request-seen';
import { isActiveFollow } from './follow-model';
import { useNewFollowerSeen } from './new-follower-seen';
import {
  hasRowMark,
  reconcileRowMarks,
  requestRowKey,
  toRowMarks,
  type RowMarks,
} from './request-row-marks';
import { useFriendRequestActions } from './use-friend-request-actions';

/**
 * 받은 친구 요청을 하나씩 띄우는 Contact Request 모달의 상태 — 2026-10-22 목업.
 *
 * 규칙(목업 설명 그대로):
 * - 요청이 오면 모달이 뜬다. 목록은 `useFriendRequestSync` 가 WS 로 바로 새로 받는다.
 * - Accept → 수락 + 토스트 "Friend request accepted."
 * - Decline → 거절 + 토스트 "Friend request declined."
 * - × 로 닫으면 요청은 서버에 그대로 남는다.
 * - **요청 하나당 모달은 처음 한 번뿐**(2026-10-22 사용자 지시). 한 번 띄운 요청은
 *   `contact-request-seen` 에 적어 두고, 앱을 다시 켜도 다시 띄우지 않는다. 그 뒤 처리는
 *   친구 탭 헤더의 요청 아이콘 → `/friend-requests` 화면에서 사용자가 한다.
 *   (같은 날 잠깐 "×로 닫으면 다음 접속 때 다시 뜬다" 였다 — 목업 설명 그대로였는데
 *   사용자가 바꿨다.)
 * - 여러 개면 순서대로 — 하나를 처리하거나 닫으면 다음 요청이 뜬다.
 * - "한 번" 은 **그 줄**에 한 번이다(2026-10-27). 요청 id 는 두 사람마다 고정이라, 거절하거나
 *   상대가 취소한 뒤 같은 사람이 다시 보낸 요청도 같은 id 로 온다 — 그건 새 요청이라 다시 뜬다.
 *   그래서 아래 기록은 전부 id + 만든 시각(`requestRowKey`)으로 적는다(`request-row-marks`).
 *
 * 예전엔 채팅 탭 위에 "메시지 요청 N건" 카드만 있었고 누르면 친구 탭으로 갔다.
 *
 * ⚠️ **앱 본화면(채팅·친구 탭)에 있을 때만** 띄운다(2026-10-22 사용자 지시). 탭 셸은
 * 모듈 등록(온보딩) 화면이 위로 밀려 올라와 있는 동안에도 아래에 마운트돼 있어서, 그냥
 * 두면 등록 안내 위에 이 모달이 덮였다. 모듈 연결 시트가 떠 있을 때도 미룬다 — 모달
 * 둘이 겹친다. 미룬 요청은 건너뛴 게 아니라서 본화면으로 돌아오면 그때 뜬다.
 */
export interface ContactRequestPrompt {
  /** 지금 띄울 요청. 없으면 모달을 닫는다. */
  current: FriendRequest | null;
  isSubmitting: boolean;
  accept: () => void;
  decline: () => void;
  close: () => void;
}

/** 지난 실행들에서 띄운 기록의 사본과, 그 사본을 마지막으로 맞춘 받은 목록. */
interface SeenBefore {
  list: readonly FriendRequest[] | undefined;
  marks: RowMarks;
}

export function useContactRequestPrompt(): ContactRequestPrompt {
  const requests = useFriendRequests();
  const actions = useFriendRequestActions();
  // 닫았거나 이미 처리한 줄(`requestRowKey`). 처리한 것도 넣는 이유: 성공 직후 목록이 다시
  // 오기 전 잠깐 같은 요청이 한 번 더 떠 보인다. id 가 아니라 줄이라, 거절한 사람이 이번 실행
  // 안에 다시 보낸 요청은 다시 뜬다.
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(() => new Set());
  const received = requests.data;
  // 지난 실행들에서 이미 띄운 요청. 마운트 때 한 번 읽는다 — 이번 실행에서 띄운 것은
  // 저장만 하고 여기엔 안 넣는다(넣으면 띄우자마자 사라진다).
  //
  // 받은 목록이 새로 오면 이 사본도 그 목록에 맞춘다(`reconcileRowMarks` — 렌더 중에 바로, 목록이
  // 바뀔 때 한 번). 옛 앱이 id 로만 적은 표시가 남아 있으면 이번 실행 안에 거절 → 같은 사람이 다시
  // 보낸 요청까지 삼킨다. 맞추는 것은 지금 목록의 결과를 바꾸지 않고, 이번 실행에 띄운 것을 넣지도
  // 않는다.
  const username = useAuthStore((state) => state.username);
  const [seenBefore, setSeenBefore] = useState<SeenBefore>(() => ({
    list: undefined,
    marks: loadSeenContactRequests(username),
  }));
  if (received !== undefined && seenBefore.list !== received) {
    const next = reconcileRowMarks(seenBefore.marks.entries, received);
    setSeenBefore({ list: received, marks: next === null ? seenBefore.marks : toRowMarks(next) });
  }
  // 저장분도 맞춘다 — 지워진 줄의 표시는 지우고, 옛 id 표시는 그 줄에 묶는다.
  useEffect(() => {
    if (username && received !== undefined) reconcileSeenContactRequests(username, received);
  }, [username, received]);
  // 이미 알던 사람(`new-follower-seen`) — 내가 방금 친구 삭제한 사람, 비공개로 바꿀 때 있던 나를
  // 추가한 사람은 승인 대기로 다시 와도 새 요청이 아니다. 위 `seenBefore` 와 달리 **살아 있는**
  // 값이라 이번 실행 중에 적힌 것도 바로 걸러진다(탭 셸은 그 사이 다시 마운트되지 않는다).
  // 아직 못 읽었으면 null — 읽기 전에 한 프레임 모달이 스쳐 뜨지 않게 그동안은 안 띄운다.
  const followerSeen = useNewFollowerSeen(received);

  const pathname = usePathname();
  const connectSheetOpen = useConnectSheetStore((state) => state.sheet?.visible === true);
  const enrolling = useSecretModuleStore((state) => state.enrollmentFlowActive);
  const onMainTab = pathname === '/chats' || pathname === '/friends';
  const blocked = !onMainTab || connectSheetOpen || enrolling;

  // 승인할 일이 있는 줄만 띄운다(2026-10-27) — 공개 계정인 나를 누가 추가한 줄(`following`)은
  // 요청이 아니다. 그 사람은 요청 화면의 "나를 추가한 사람" 과 친구 탭 배지로 알린다. 옛 서버 줄은
  // 상태 칸이 없어 요청으로 읽힌다(예전 그대로).
  const pending =
    followerSeen === null
      ? null
      : ((received ?? []).find(
          (request) =>
            request.status === 'pending' &&
            !isActiveFollow(request) &&
            !skipped.has(requestRowKey(request)) &&
            !hasRowMark(seenBefore.marks, request) &&
            !hasRowMark(followerSeen, request),
        ) ?? null);
  const current = blocked ? null : pending;

  // 실제로 화면에 뜬 순간 "봤다" 로 적는다 — 온보딩 중이라 미뤄진 요청은 아직 안 본 것이다.
  const currentKey = current === null ? null : requestRowKey(current);
  useEffect(() => {
    if (currentKey !== null && username) markContactRequestSeen(username, currentKey);
  }, [currentKey, username]);

  const skip = (rowKey: string) => setSkipped((prev) => new Set(prev).add(rowKey));

  const accept = () => {
    if (current === null) return;
    const key = requestRowKey(current);
    actions.accept(current.request_id, () => skip(key));
  };

  const decline = () => {
    if (current === null) return;
    const key = requestRowKey(current);
    actions.decline(current.request_id, () => skip(key));
  };

  const close = () => {
    if (current !== null) skip(requestRowKey(current));
  };

  return {
    current,
    isSubmitting: actions.isSubmitting,
    accept,
    decline,
    close,
  };
}
