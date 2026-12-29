import { useCallback, useEffect } from 'react';
import { Alert } from 'react-native';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { translate } from '@/features/i18n/language-store';

import { useCopresenceStore } from './copresence-lock-store';

interface CopresenceResponse {
  copresence_required?: boolean;
}

/**
 * 이 방의 "내 메시지 잠금"(동시 접속 요구) 설정.
 *
 * 정본은 서버다. 클라 스토어는 앱을 재시작하면 비므로 방에 들어올 때마다 서버에서
 * 읽어 맞춘다 — 이 기능에서 가장 나쁜 상태는 "켠 줄 알았는데 안 켜져 있는" 것이라
 * 로컬 값만 믿고 버튼을 그리면 안 된다.
 *
 * 토글은 낙관적으로 반영하고 실패하면 되돌린다. 서버가 받아들이지 못한 설정을 켜진
 * 것처럼 두면 같은 오해가 생긴다.
 *
 * ## ⚠️ 로컬 키와 서버 키가 다르다 (방장별 방 분리 · 2026-08-10)
 *
 * - **로컬**(`copresence-lock-store`)은 `roomId` 축이다. 방 재실 게이트가 방을 나가는
 *   그 순간 이 값을 읽어 회수 신호를 보낼지 정하고(`room-presence-gate`), 폭파도
 *   방 단위로 지운다.
 * - **서버**(`/peers/{peer}/copresence`)는 **peer 축**이다. 잠금 판정
 *   (`kauthor.py` `_author_present` → `is_copresence_required(author, requester)`)이
 *   `peer_kauthor_meta` 의 (user_id, peer_user_id) 행을 읽기 때문이다. 방 id 를 그
 *   슬롯에 넣으면 아무도 읽지 않는 유령 행이 만들어지고 **잠금이 조용히 무력화된다.**
 *
 * 그래서 `serverPeerId` 를 따로 받는다. 미지정이면 예전처럼 `roomId` 를 그대로 쓴다
 * (그룹·옛 peer 축 호출부 호환).
 *
 * 알려진 한계: 서버 축이 peer 라 **같은 상대의 두 방이 이 설정을 공유한다.** 방 단위로
 * 좁히려면 서버가 `sd_` 방을 알아야 하는데 그건 무저장 규율과 충돌한다 — 후속 과제.
 */
export function useCopresenceSetting(
  roomId: string,
  serverPeerId?: string,
): {
  required: boolean;
  toggle: () => void;
} {
  // 서버 축 — peer. 로컬 축은 roomId 그대로 (위 ⚠️ 참조).
  const apiTarget = serverPeerId !== undefined && serverPeerId !== '' ? serverPeerId : roomId;
  const required = useCopresenceStore((s) => s.mine[roomId] === true);
  const setMine = useCopresenceStore((s) => s.setMine);

  useEffect(() => {
    if (!roomId) return;
    let cancelled = false;
    void apiClient
      .request<CopresenceResponse>(endpoints.peerCopresence(apiTarget))
      .then((res) => {
        if (cancelled) return;
        // setMine 은 로컬에도 남긴다 — 방 재실 게이트가 방을 나가는 **그 순간**
        // 이 값을 읽어 회수 신호를 보낼지 정해야 하는데 서버 왕복을 기다릴 수 없다.
        setMine(roomId, res?.copresence_required === true);
      })
      .catch(() => {
        // 조회 실패는 조용히 넘어간다 — 여기서 임의로 false 로 덮으면 실제로 켜져
        // 있는 방이 꺼진 것처럼 보인다. 서버 강제는 그대로 살아 있으므로 화면만
        // 이전 값을 유지한다.
      });
    return () => {
      cancelled = true;
    };
  }, [roomId, apiTarget, setMine]);

  const toggle = useCallback(() => {
    const next = !required;
    setMine(roomId, next);
    void apiClient
      .request(endpoints.peerCopresence(apiTarget), {
        method: 'PUT',
        body: { required: next },
      })
      .catch(() => {
        setMine(roomId, !next);
        Alert.alert(
          translate('Setting failed', '설정 실패'),
          translate("Couldn't change My message lock.", '내 메시지 잠금을 변경하지 못했습니다.'),
        );
      });
  }, [required, roomId, apiTarget, setMine]);

  return { required, toggle };
}
