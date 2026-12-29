/**
 * P2-E · 그룹 K_author · WSS · 앱-레벨 · 구독자.
 *
 * ## 왜 · 앱-레벨 · 인가
 *
 * 이전 (Phase C · 초안) · use-group-kauthor-hydration · 안에서 · 개별 · 그룹 · mount
 * 마다 · `onGroupGkekWrapOffered` · `onGroupKAuthorOffered` · 리스너 · 등록. 문제:
 * 참여자 · 앱이 · 그 · 특정 · sg_ · 그룹 · 화면 · 을 · 열지 · 않은 · 상태에서 · WSS
 * · 프레임이 · 도착하면 · dispatcher · 는 · fanout · 대상 · 리스너 · 부재 · 프레임 ·
 * 조용히 · 드롭. 다음 · mount · 시 · 아무것도 · 못 · 받음 · (Bob · 영구 · 잠금).
 *
 * 이 · 훅은 · `_layout.tsx` · 앱 · 부트 · 시점 · 한 · 번만 · mount · 어떤 · sg_ · 그룹
 * 이 · 열려 · 있는지 · 무관하게 · 프레임 · 처리:
 *   - `group_gkek_wrap_offered` → · module · installGkek (0x52)
 *   - `group_kauthor_offered`   → · signature 검증 + module · unwrapGroupKAuthorUnderGkek (0x57) + · store · 캐시
 *
 * 처리 · 후 · secret-group-message-db · pending queue · flush · + · zustand · store
 * loadGroup · 재실행 · UI · 자동 · 갱신 (봉인 · 재삽입된 · 옛 메시지 · 즉시 · 보임).
 *
 * ## per-group hydration · 훅 · 과의 · 역할 · 분리
 *
 * `use-group-kauthor-hydration` · 는 · 이제 · sg_ · 그룹 · mount · 시 · 능동 · 액션
 * · (owner mintGkek · 자기 K_author · seal + relay · self acquire · pending flush)
 * · 만 · 담당. 인바운드 · 처리 · 는 · 여기서 · 전담.
 *
 * ## Fail-safe
 *
 * 모든 · 실패 · try/catch · silent · not_connected · warn · 나머지 · console.warn.
 * 앱 · 부트 · 시점 · 등록 · unmount · 없음 (앱 · 종료 · 까지 · 상시). 소켓 · 재연결 ·
 * dispatcher · 재-mount · 시 · 리스너 · 유지 (`kauthor-relay-dispatcher.unmount` · 는
 * · groupOfferedListeners · 를 · 명시적으로 · clear · 하지 · 않음 · dispatcher · 주석
 * · 참고).
 */

import { useEffect } from 'react';

import { base64ToBytes } from '@/crypto/normal/prekeys';
import { fetchIdentityPub } from '@/features/chats/normal-message-api';
import type { SecretGroupMessageDao } from '@/features/chats/secret-group-message-db';
import { useSecretGroupMessageStore } from '@/features/chats/secret-group-message-store-instance';
import { useAuthStore } from '@/store/auth-store';

import { useGroupKAuthorSessionStore, type GroupId } from './group-kauthor-session-store';
import { getGroupSecretModuleClient } from './group-secret-module-provider';
import { kauthorRelayDispatcher } from './kauthor-relay-dispatcher';
import { SecretModuleRequestError } from './types';

/**
 * DAO · pending queue · flush · 후 · 그룹 · store · loadGroup · 재실행.
 *
 * flush · 만 · 하면 · row · 는 · 재삽입 · 되지만 · zustand · Map · 갱신 · 안 되어
 * · UI · 는 · 다음 · trigger · (다음 · 메시지 · 도착 · 등) · 까지 · 옛 · 상태 · 유지.
 * loadGroup · 호출 · 로 · Map · 갱신 · React · 자동 · 재렌더 · 봉인 재삽입 · 옛 메시
 * 지 · 즉시 · 노출.
 *
 * 1:1 · `normal-message-subscription.ts:299` · `loadConversation` · 재실행 · 패턴과
 * · 정합. dao === null · (bindSecretGroupMessageDao · 부트 · 미완결) · silent · skip.
 */
export async function flushGroupPendingAndReload(
  groupId: GroupId,
  authorId: string,
): Promise<void> {
  const state = useSecretGroupMessageStore.getState();
  const dao = state.dao as SecretGroupMessageDao | null;
  let flushed = 0;
  // pending 재삽입은 best-effort 다. 실패하거나 DAO 가 아직 안 붙었어도 **아래
  // 재-hydrate 는 건너뛰지 않는다** — 화면을 다시 그리는 것이 이 함수의 본체다.
  if (dao !== null && typeof dao.flushPendingForAuthor === 'function') {
    try {
      flushed = await dao.flushPendingForAuthor(groupId, authorId);
    } catch (err) {
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn(
          `[P2-E ws-sub] flushPending · non-fatal · gid=${groupId} author=${authorId} ·`,
          err,
        );
      }
    }
  }
  // ⚠️ `flushed === 0` 이어도 **반드시 다시 읽는다.**
  //
  // 예전엔 여기서 early return 했다. 그런데 K_author 를 다시 받은 상황이 바로 그
  // 경우다 — 행은 이미 DB 에 있고 잠긴 채 화면에 그려져 있을 뿐이라 pending 큐에
  // 넣을 게 없다. 그래서 자석을 다시 붙여도 **방을 나갔다 들어와야** 보였다
  // (2026-08-07 · 비밀 1:1 은 즉시 풀리는데 그룹만 안 풀림).
  //
  // 1:1 의 짝인 `sweepRestore` 는 조건 없이 `loadConversation` 을 부른다. 다시
  // 읽는 비용은 그 방 행 몇 개를 복호하는 것뿐이고, 안 읽으면 사용자는 키가
  // 돌아온 걸 알 방법이 없다.
  try {
    await state.loadGroup(groupId);
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      console.log(
        `[P2-E ws-sub] flush + reload · gid=${groupId} author=${authorId} · rows=${flushed}`,
      );
    }
  } catch (err) {
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      console.warn(`[P2-E ws-sub] loadGroup · non-fatal · gid=${groupId} ·`, err);
    }
  }
}

/**
 * WSS · `group_gkek_wrap_offered` · 처리. 초대된 · 신규 · 참여자가 · 자기 · module
 * · GKEK · install (0x52). 성공 · 이후 · 해당 · sg_ · 그룹 · mount · 시 · hydration
 * · 훅 · seal · unwrap · 가능.
 *
 * signature · 검증 · 없음 (GKEK · wrap · 자체는 · 봉인만 · 인증 · module · scalar
 * · 로만 · 풀림 · MITM · X25519 · ECDH · 실패로 · AUTH_FAIL). installGkek · 자체는
 * · idempotent · 이미 · 받았어도 · 덮어씀 · 동일값.
 */
async function handleGkekWrapOffer(frame: {
  group_id: string;
  from_user_id: string;
  wrapped_gkek_base64: string;
}): Promise<void> {
  try {
    const client = getGroupSecretModuleClient();
    const wrap = base64ToBytes(frame.wrapped_gkek_base64);
    await client.installGkek(frame.group_id, wrap);
    // ⚠️ release 에서도 남긴다 (2026-08-17). 예전엔 성공도 `module not wired` 도
    // `__DEV__` 안에서만 찍혀서, 릴리즈에서는 **GKEK 오퍼가 통째로 사라져도 흔적이
    // 0줄**이었다. 그 상태의 멤버는 발신이 `kauthor_missing_self` 로 죽는데
    // 원인을 가릴 단서가 없다. 이 줄이 "왔는가/설치됐는가" 를 가른다.
    console.warn(
      `[P2-E ws-sub] installGkek · 설치 완료 · gid=${frame.group_id} from=${frame.from_user_id}`,
    );
  } catch (err) {
    if (err instanceof SecretModuleRequestError && err.kind === 'not_connected') {
      // 모듈이 아직 안 붙었다 — **이 오퍼는 여기서 사라진다.** 서버는 gkek_wrap 을
      // 저장하지 않으므로 재전송이 없다. 멤버 쪽 hydration 이 GKEK 없음을 감지해
      // `gkek_request` 를 보내는 것이 유일한 복구 경로다(`gkek-request-signal`).
      console.warn(
        `[P2-E ws-sub] installGkek · 모듈 미배선 · 이 오퍼는 유실된다 · gid=${frame.group_id}`,
      );
      return;
    }
    console.warn(
      `[P2-E ws-sub] installGkek · FAILED · gid=${frame.group_id} from=${frame.from_user_id} ·`,
      err,
    );
  }
}

/**
 * WSS · `group_kauthor_offered` · 처리. author · 의 · phone · identity 로 · 서명 ·
 * 검증 · 후 · module · GKEK · unwrap (0x57) · store · 캐시. flush + reload · UI · 자동.
 *
 * author · identity · 미등록 (fetchIdentityPub · null) · skip · 그 · author · 다음
 * · online · 시 · `restore_kauthor` · (dispatcher · sweepRestore) · 재-fetch · 시나
 * 리오. 서명 · 실패 · store · 내부 · SecretModuleRequestError('auth_fail') · throw.
 */
async function handleKAuthorOffer(frame: {
  group_id: string;
  author_id: string;
  wrap_base64: string;
  signature_base64: string;
}): Promise<void> {
  try {
    const authorIkPub = await fetchIdentityPub(frame.author_id);
    if (authorIkPub === null) {
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn(
          `[P2-E ws-sub] hydrate · author identity not registered · gid=${frame.group_id} author=${frame.author_id}`,
        );
      }
      return;
    }
    await useGroupKAuthorSessionStore.getState().acquireRemoteGroupKAuthor({
      groupId: frame.group_id,
      authorId: frame.author_id,
      wrap: base64ToBytes(frame.wrap_base64),
      signature: base64ToBytes(frame.signature_base64),
      authorIkPub,
    });
    await flushGroupPendingAndReload(frame.group_id, frame.author_id);
  } catch (err) {
    if (err instanceof SecretModuleRequestError && err.kind === 'not_connected') {
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn(
          `[P2-E ws-sub] hydrate · module not wired · gid=${frame.group_id} author=${frame.author_id}`,
        );
      }
      return;
    }
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      console.warn(
        `[P2-E ws-sub] hydrate · FAILED · gid=${frame.group_id} author=${frame.author_id} ·`,
        err,
      );
    }
  }
}

/**
 * 앱-레벨 · 구독자 · 훅. `_layout.tsx` · 한 · 번만 · mount. 앱 · 종료 · 시 · 자연 ·
 * cleanup (return · unsub · 함수). 로그아웃 · 후 · 재로그인 · 시나리오 · 리스너 ·
 * 유지 · 문제 · 없음 (author_id · 필터 · 로 · 자기 · 프레임 · skip · 다른 · 계정 ·
 * 프레임 · 도착 · 은 · 서버 · WSS · 세션 · 축 · 이 · 자연 · 분리).
 */
export function useGroupKAuthorWsSubscriber(): void {
  useEffect(() => {
    const unsubGkek = kauthorRelayDispatcher.onGroupGkekWrapOffered((frame) => {
      void handleGkekWrapOffer(frame);
    });
    const unsubKAuthor = kauthorRelayDispatcher.onGroupKAuthorOffered((frame) => {
      const selfId = useAuthStore.getState().username;
      if (frame.author_id === selfId) return;
      void handleKAuthorOffer(frame);
    });
    return () => {
      unsubGkek();
      unsubKAuthor();
    };
  }, []);
}
