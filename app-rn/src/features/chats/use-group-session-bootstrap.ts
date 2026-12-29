/**
 * 그룹 Sender Keys 세션 부트스트랩 · **정상/비밀 그룹 공용**.
 *
 * ## 왜 별도 훅인가
 *
 * 이 배선은 원래 `useNormalGroup` (정상 그룹 wrapper) 안에만 있었다. 비밀 그룹
 * 훅(`useSecretGroup`)은 wrapper 를 건너뛰고 `useNormalGroupWithDeps` 를 직접
 * 호출하므로 **같은 보호막 밖에 있었고**, 그래서 정상 그룹은 되는데 비밀 그룹만
 * 안 되는 증상이 반복해서 나왔다 (2026-08-06 실기기):
 *
 *   - 초대받은 쪽이 자기 Sender Chain 을 영영 못 만들어 발신이
 *     `own sender chain not yet initialized` 로 실패
 *   - 로컬 group meta 가 비어 fan-out 대상이 0명 → 전송 0건인데 'sent' 로 승격
 *
 * 같은 코드를 두 훅에 복사하면 다음 리팩터에서 또 갈라진다. 한 곳에서만 나오게
 * 하고 양쪽이 호출한다.
 *
 * ## 하는 일 두 가지
 *
 * 1. **로컬 meta sync** — 서버 참여자 목록이 도착했는데 로컬 group summary 가
 *    비어 있으면 서버 값으로 upsert. 발신 fan-out 은 로컬 store 를 조회하므로
 *    이게 없으면 memberIds=[] 로 silent self-echo 가 된다.
 *
 * 2. **Auto-bootstrap** — 초대만 받은 (owner 아님) 참가자가 자기 own Sender Chain
 *    을 생성하고 다른 멤버에게 배포. 판정:
 *      - `loadSenderChain(groupId) === null` → owner 배포조차 미도착 · 대기
 *      - `ownChain.chainKey.length === 0` → 배포는 왔고 자기 chain 없음 · join
 *      - `ownChain.chainKey.length > 0` → 이미 완료 · skip
 *
 * 재실행 트리거: `senderKeyBump` (WS SKDM install 카운터 · sessionStore 참조는
 * 안 바뀌므로 이게 유일한 React 반응 신호) + 5초 timer 폴백 (WS 신호를 놓친
 * 극단 케이스 최후 회복 · 자기 chain 이 있으면 즉시 exit 이라 비용은 SQL 1회).
 *
 * 중복 실행은 `inFlight` + `doneFor` ref 로 막는다 (idempotent).
 */

import { useEffect, useRef } from 'react';

import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import type { PrekeyStore } from '@/crypto/normal/prekeys';
import type { SessionStore } from '@/crypto/normal/session-store/session-store';

import { getOwnChainResetEpoch } from '@/features/crypto/identity-takeover-check';

import { fetchIdentityPub } from './normal-message-api';
import { requestSenderKeyDist } from './normal-group-api';
import { joinNormalGroup as joinNormalGroupClient } from './normal-group-lifecycle-client';
import { useNormalGroupStore } from './normal-group-store-instance';

/**
 * SKDM 재요청 dedup — 이 훅은 5초 타이머로 재시도하므로 창이 없으면
 * `sender_key_dist/request` 를 초당 여러 번 쏟아붓는다. 상대 앱이 응답 SKDM 을
 * 배포할 시간을 준다 (`normal-group-ws` 의 UnknownGroup 재요청과 같은 정책).
 */
const SENDER_KEY_REREQUEST_WINDOW_MS = 60_000;
const senderKeyRerequestedAt = new Map<string, number>();

/**
 * "나는 이 방 멤버인데 sender chain 이 하나도 없다" 를 스스로 신고한다.
 *
 * 예전에는 이 신고를 **들어온 그룹 메시지 없이는** 할 방법이 없었다 — 유일한
 * 트리거가 `processGroupDelivery` 안에 있었고, 비밀 그룹(sg_)에서는 그보다 앞선
 * K_author 게이트에 먼저 막혔다. 그래서 아무것도 못 받는 멤버는 아무것도
 * 요청하지 못하는 자기유지 상태에 빠졌다.
 *
 * best-effort — 실패해도 부트스트랩 자체를 막지 않는다.
 */
function requestSenderKeysFrom(groupId: string, memberIds: string[]): void {
  const now = Date.now();
  for (const memberId of memberIds) {
    const key = `${groupId}::${memberId}`;
    const last = senderKeyRerequestedAt.get(key);
    if (last !== undefined && now - last < SENDER_KEY_REREQUEST_WINDOW_MS) continue;
    senderKeyRerequestedAt.set(key, now);
    void requestSenderKeyDist(groupId, memberId).catch((err: unknown) => {
      console.warn(
        `[group-session-bootstrap] SKDM 재요청 실패 · group=${groupId} · from=${memberId} ·`,
        (err as Error).message,
      );
    });
  }
}

export interface GroupSessionBootstrapParams {
  groupId: string;
  currentUserId: string;
  /** 봉인 GroupState 복호 결과 (또는 서버 conversations 폴백). */
  serverMembers: string[];
  identityProvider: IdentityKeyProvider | null;
  identityPub: Uint8Array | null;
  sessionStore: SessionStore | null;
  prekeyStore: PrekeyStore | null;
  /** 모든 게이트가 열렸는지 (auth + crypto + store). false 면 no-op. */
  ready: boolean;
  /** WS SKDM install 카운터 · 재실행 트리거. */
  senderKeyBump: number;
}

export function useGroupSessionBootstrap(params: GroupSessionBootstrapParams): void {
  const {
    groupId,
    currentUserId,
    serverMembers,
    identityProvider,
    identityPub,
    sessionStore,
    prekeyStore,
    ready,
    senderKeyBump,
  } = params;

  // 배열 그대로를 dep 에 쓰면 매 렌더 새 참조라 effect 가 계속 재실행된다.
  const serverMembersKey = serverMembers.join(',');

  // 1. 로컬 group meta sync — fan-out · K_author relay recipient 가 모두 이 store 를
  //    보므로 반드시 선행.
  //
  //    출처 우선순위: 서버 GroupState → Sender Chain.
  //    초대받은 쪽은 로컬 meta 를 만들지 않고, 봉인 GroupState 는 그룹 마스터 키가
  //    없으면 200 을 받고도 복호가 안 된다. 그 경우 Sender Chain 에 남은 상대가
  //    유일한 근거다 (SKDM 을 실제로 주고받은 흔적).
  //
  //    이게 비면 `author_key_relay` 가 recipient 0명으로 나가 서버는 200 을 주는데
  //    아무에게도 전달되지 않는다 — 상대는 이 사람의 K_author 를 영영 못 받아
  //    메시지를 복호할 수 없다 (2026-08-06 실기기 · bobb→alice 단방향 불통).
  useEffect(() => {
    if (!ready) return;
    if (groupId === '') return;
    if (sessionStore === null) return;
    let cancelled = false;
    void (async () => {
      const summary = useNormalGroupStore
        .getState()
        .groupSummaries.find((s) => s.groupId === groupId);
      if (summary !== undefined && summary.memberIds.length > 0) return;

      let members = serverMembers;
      if (members.length === 0) {
        try {
          const state = await sessionStore.loadSenderChain(groupId);
          if (cancelled) return;
          if (state !== null) {
            members = [...state.otherChains.keys()].filter((id) => id !== '');
          }
        } catch {
          return; // 다음 trigger 에 재시도.
        }
      }
      if (cancelled || members.length === 0) return;

      // 자기 자신을 포함해 저장한다 (memberIds 계약 · 소비처가 self 를 필터링).
      const withSelf = members.includes(currentUserId) ? members : [...members, currentUserId];
      await useNormalGroupStore
        .getState()
        .upsertGroupMeta({
          groupId,
          groupName: null,
          ownerId: currentUserId,
          memberIds: withSelf,
        })
        .catch(() => {
          // best-effort · 실패해도 다음 렌더에 재시도.
        });
    })();
    return () => {
      cancelled = true;
    };
    // serverMembers 는 key 문자열로 비교 (위 주석). senderKeyBump 는 SKDM 설치 후
    // 체인이 채워진 시점에 이 sync 를 다시 돌리는 신호다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, groupId, serverMembersKey, currentUserId, sessionStore, senderKeyBump]);

  // 2. Auto-bootstrap — 자기 own Sender Chain 생성 + 배포.
  const inFlight = useRef(false);
  const doneFor = useRef<string | null>(null);

  useEffect(() => {
    if (!ready) return;
    if (groupId === '') return;
    if (sessionStore === null) return;

    let cancelled = false;

    const attempt = async (): Promise<void> => {
      if (cancelled) return;
      if (inFlight.current) return;
      // 열려 있는 방에서 내 체인이 비워지면 완료 표시도 무효다 — 다음 타이머에 다시 만든다.
      const doneKey = `${groupId}#${getOwnChainResetEpoch()}`;
      if (doneFor.current === doneKey) return;
      inFlight.current = true;
      try {
        const state = await sessionStore.loadSenderChain(groupId);
        if (cancelled) return;
        if (state !== null && state.ownChain.chainKey.length > 0) {
          doneFor.current = doneKey; // 이미 완료 (owner 이거나 이전 join).
          return;
        }
        const summary = useNormalGroupStore
          .getState()
          .groupSummaries.find((s) => s.groupId === groupId);
        const memberIds = summary?.memberIds ?? serverMembers;
        const others = memberIds.filter((id) => id !== currentUserId && id !== '');

        if (state === null) {
          // ⚠️ 예전에는 여기서 그냥 `return` 했다. 그 한 줄이 초대받은 멤버의
          // **단일 실패점**이었다 — 방장 SKDM 이 한 번이라도 유실되면 자기
          // chain 을 영영 못 만들고, 발신은 `MissingGroupState` 로 죽으며,
          // 스스로 회복할 경로가 없었다 (2026-08-16 실측: 방장의 봉인이
          // prekey 404 로 실패해 SKDM 이 아예 안 나갔고, 받는 쪽은 며칠이
          // 지나도 낫지 않았다).
          //
          // `joinNormalGroup` 은 `prior === null` 을 정상 처리하도록 **명시적으로
          // 설계돼** 있다 (그 docstring 1번 항목: "null 이면 empty state 로 시작").
          // 즉 게이트만 열면 된다.
          if (others.length === 0) {
            // 멤버를 모르면 chain 을 만들어도 배포할 곳이 없다 — 로컬 meta sync
            // (위 effect) 가 채워질 때까지 기다린다. 여기서 만들어 버리면
            // fan-out 0명인 채로 doneFor 가 찍혀 오히려 조용히 굳는다.
            return;
          }
          // 내 chain 을 만들기 전에, 남들 chain 도 다시 달라고 요청해 둔다.
          // 안 그러면 나는 보낼 수 있는데 남의 메시지는 못 읽는 반쪽 상태가 된다.
          requestSenderKeysFrom(groupId, others);
        }

        await joinNormalGroupClient(
          { groupId, otherMemberIds: others },
          {
            currentUserId,
            identityProvider: identityProvider as IdentityKeyProvider,
            identityPub: identityPub as Uint8Array,
            sessionStore,
            prekeyStore: prekeyStore as PrekeyStore,
            identityLookup: (userId: string) => fetchIdentityPub(userId),
            now: Date.now,
          },
        );
        if (!cancelled) doneFor.current = doneKey;
      } catch (err) {
        // 실패해도 doneFor 를 찍지 않아 다음 trigger 에 재시도된다.
        console.warn(
          `[group-session-bootstrap] joinNormalGroup FAILED · group=${groupId} ·`,
          (err as Error).message,
        );
      } finally {
        inFlight.current = false;
      }
    };

    void attempt();
    const timer = setInterval(() => {
      void attempt();
    }, 5_000);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
    // serverMembers 는 key 문자열로 비교 (위 주석).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    ready,
    groupId,
    sessionStore,
    currentUserId,
    identityProvider,
    identityPub,
    prekeyStore,
    serverMembersKey,
    senderKeyBump,
  ]);
}
