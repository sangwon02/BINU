/**
 * Option B · Secret Chat · 그룹 파이프라인 훅 · 정상 그룹 훅 재사용 wrapper.
 *
 * `useNormalGroupWithDeps` 델리게이트 · 계약 · UseNormalGroupResult 그대로 ·
 * 컴포넌트 · 변경 없이 · 사용 가능.
 *
 * ## 멤버 sync · 부트스트랩은 공용 훅(`useGroupSessionBootstrap`)이 담당한다
 *
 * 예전엔 이 훅이 알맹이(`useNormalGroupWithDeps`)만 직접 호출했다. 그런데 그룹을
 * 실제로 쓸 수 있게 만드는 두 effect 는 바깥 래퍼 `useNormalGroup` 안에만 있어서
 * 비밀 그룹만 통째로 빠졌고, 결과는 "비밀 그룹은 메시지를 보낼 수 없다" 였다:
 *   • 자기 sender chain 이 없어 send 가 `MissingGroupState` 로 죽고
 *     (`use-normal-group.ts` 의 loadSenderChain null 분기),
 *   • 설령 체인이 있어도 로컬 group meta 의 memberIds 가 비어 fan-out 없이
 *     'sent' 로 승격돼 아무에게도 가지 않았다.
 * 같은 코드를 두 훅에 복사하면 다음 리팩터에서 또 갈라지므로, 두 effect 는
 * `use-group-session-bootstrap.ts` 로 모았고 정상/비밀 그룹 훅이 함께 부른다.
 *
 * ## ⚠️ 왜 vault 가 아니라 **정상** SessionStore 를 쓰는가 (제일 틀리기 쉬운 곳)
 *
 * "비밀방이니 체인도 vault(`binu-secret-sessions.db`)에" 가 자연스러워 보이고,
 * 실제로 한 번 그렇게 만들었다가 되돌렸다. 이유는 **sender key seed 봉투가 그룹
 * 봉투가 아니라 1:1 Signal 봉투**이기 때문이다:
 *   • 봉인: `normal-group-lifecycle-client.ts` 의 `sealSenderKeyDistributionFor` 가
 *     `deps.sessionStore.loadSession(recipientId)` — **1:1 세션**을 쓴다.
 *   • 개봉: `normal-group-ws.ts` 의 `processSenderKeyDist` 가
 *     `config.sessionStore.loadSession(senderId)` — 그 config 는
 *     `normal-group-subscription.ts` 가 `useCryptoStore.sessionStore`(정상 DB) 로
 *     **고정**해서 만든다. 1:1 구독과 달리 vault 라우팅 분기가 아예 없다.
 * 즉 여기에 vault 를 넣으면 다른 금고로 잠그고 다른 금고 열쇠로 여는 꼴이 되어
 * seed 가 설치되지 않고, 그 실패는 `normal-group-ws.ts` 가 sender-key-dist 경로의
 * onError 를 통째로 삼켜서 **로그 한 줄 없이** "보냈는데 상대에게 안 뜬다" 가 된다.
 * 게다가 봉인 과정이 vault 에 그 상대의 1:1 세션을 새로 써버려서, 나중에 그 사람과
 * **비밀 1:1** 을 시작하면 ekPub 없는 continuation 을 보내고 수신측이 NO-ACK 로
 * 영구히 막힌다(`normal-message-ws.ts` 의 "세션 영구 분열" 주석이 경고하는 그것).
 * 그래서 비밀 그룹의 Sender Keys 파이프라인은 봉인·개봉·체인을 **전부 정상 스토어**
 * 로 통일한다. vault 는 아래 `ready` 의 `vaultPhase === 'open'` 으로 **접근 게이트**
 * 역할만 한다 — 모듈이 없으면 이 훅은 noop 을 돌려준다. 비밀 그룹의 보안층은 체인
 * 위치가 아니라 · K_author ct_double (wire) + SQLCipher 메시지 store 스왑 (아래
 * secretGroup deps) 이다.
 *
 * 남는 것(별도 작업): 비밀 그룹의 세션·체인 상태가 K_seal vault 가 아니라
 * `binu-normal-sessions.db` 에 산다. 이건 이번 변경으로 생긴 게 아니라 수신 경로가
 * 원래 그랬던 것이고(그래서 발신만 vault 로 옮기면 위처럼 깨진다), 제대로 닫으려면
 * 그룹 구독에 vault 라우팅을 넣어야 한다.
 */

import { useCallback, useMemo } from 'react';

import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import type { PrekeyStore } from '@/crypto/normal/prekeys';
import type { SessionStore } from '@/crypto/normal/session-store';
import { useSecretGroupMessageStore } from '@/features/chats/secret-group-message-store-instance';
import {
  useNormalGroupWithDeps,
  type NormalGroupDeps,
  type SendGroupMediaMessageInput,
  type UseNormalGroupResult,
} from '@/features/chats/use-normal-group';
import { useConversations } from '@/api/hooks/useConversations';
import { useGroupInfo } from '@/features/chats/use-group-info';
import { useGroupSessionBootstrap } from '@/features/chats/use-group-session-bootstrap';
import { useNormalGroupStore } from '@/features/chats/normal-group-store-instance';
import { getGroupEpochChat } from '@/features/chats/epoch/use-epoch-conversation';
import { isEpochGroupId } from '@/crypto/group/group-identity';
import { useAuthStore } from '@/store/auth-store';
import { useCryptoStore } from '@/store/crypto-store';

import { useGroupKAuthorSessionStore, type GroupId } from './group-kauthor-session-store';
import { useSecretModuleStore } from './secret-module-store';
import { useSecretVaultStore } from './secret-vault-store';
import type { AuthorId } from './types';
import { useSecretGroupKAuthorHydration } from './use-group-kauthor-hydration';

/**
 * Secret Chat 그룹 파이프라인 훅. `groupId` · 정상 채팅과 · 동일 계약.
 *
 * ## P2-E 층 (2026-08-03)
 *
 * useNormalGroupWithDeps 위에 · `useSecretGroupKAuthorHydration` 을 얹어 · K_author
 * 라이프사이클 (자기 PUT · 참여자 GET/WS · self-secret-groups 등록) 배선. 실 메시지
 * SQLCipher 재봉인은 · 다음 슬라이스 (use-normal-group 내부 파이프라인 변경 필요).
 */
export function useSecretGroup(groupId: string): UseNormalGroupResult {
  const currentUserId = useAuthStore((s) => s.username);
  const epochRoom = isEpochGroupId(groupId);

  const identityProvider = useCryptoStore((s) => s.identityProvider);
  const identityPub = useCryptoStore((s) => s.identityPub);

  // ⚠️ Sender Keys 체인은 **정상 파이프라인의 sessionStore 가 정본** (2026-08-06
  // 실기기 · 상세는 파일 상단 docstring). 그룹 생성 (new-group.tsx) 과 앱-레벨 수신
  // 구독 (normal-group-subscription) 이 둘 다 crypto-store sessionStore 에 체인을
  // 저장/조회하는데, 이 훅만 vault sessionStore 를 보면 발신이 자기 체인을 못
  // 찾아 MissingGroupState 로 죽는다 (split-brain · 1:1 래퍼 복사 잔재).
  // 비밀 그룹의 보안층은 체인 위치가 아니라 · K_author ct_double (wire) +
  // SQLCipher 메시지 store 스왑 (아래 secretGroup deps) 이다.
  const sessionStore = useCryptoStore((s) => s.sessionStore);
  const prekeyStore = useCryptoStore((s) => s.prekeyStore);
  const vaultPhase = useSecretVaultStore((s) => s.phase);

  // K_author 재획득 · modulePhase 트리거 (1:1 useSecretConversation 과 동일 규율).
  // 모듈이 · 잠깐 · 끊긴 · 후 · 재부착 · 시 · 자동 · 재-hydrate.
  const modulePhase = useSecretModuleStore((s) => s.phase);

  // fan-out 멤버 폴백 · 봉인 GroupState 복호 결과.
  //
  // ⚠️ 정상 그룹 wrapper (`useNormalGroup`) 에는 서버 멤버로 로컬 store 를 채우는
  // sync effect 가 있는데, 이 훅은 `useNormalGroupWithDeps` 를 직접 쓰므로 그
  // 보호막이 없었다 — 로컬 캐시가 비는 순간 fan-out 이 0명이 되어 전송 없이
  // 'sent' 로 승격됐다 (2026-08-06 실기기 · 비밀 그룹 · 서버 messages/send 0건).
  const groupInfo = useGroupInfo(groupId);
  // 봉인 GroupState 복호 결과. **내 폰에 그룹 마스터 키가 있어야** 나온다 —
  // 초대받은 쪽은 키가 늦게 도착하거나 못 받으면 이게 영영 빈 배열이다.
  const sealedMemberIds = groupInfo.payload?.members ?? [];
  // 마지막 보루 — 서버 대화 목록의 참가자. 방 라우팅(`chat/[conversationId]`)이
  // 이미 이 값으로 대표 상대를 정하고 있어 두 폰 모두에서 신뢰할 수 있다.
  //
  // ⚠️ 이 소스가 없으면 **초대받은 쪽이 자기 K_author 를 아무에게도 못 보낸다.**
  // 실기기에서 Alice→Bob 은 가는데 Bob→Alice 만 안 가는 비대칭으로 나타났다:
  // 방을 만든 Alice 는 로컬 캐시에 멤버가 있고, 초대받은 Bob 은 로컬도 봉인
  // state 도 비어 relay 수신자가 0명이었다 (2026-08-06).
  //
  // ⚠️ React Query 훅이다 — 이 훅을 렌더하는 테스트는 QueryClientProvider 가
  // 없으면 'No QueryClient set' 으로 통째로 죽는다.
  // `__tests__/features/module/option-b/use-secret-group.test.ts` 에 mock 을 뒀다.
  const conversations = useConversations();
  const summaryMemberIds =
    conversations.data?.find((c) => c.conversation_id === groupId)?.participant_user_ids ?? [];
  const serverMemberIds = sealedMemberIds.length > 0 ? sealedMemberIds : summaryMemberIds;
  const serverMembersKey = serverMemberIds.join(',');

  // WS SKDM install 카운터 · 부트스트랩 재실행 트리거 (정상 그룹과 동일 신호).
  // sessionStore 참조는 안 바뀌므로 이 값이 유일한 React 반응 경로다.
  const senderKeyBumpForGroup = useNormalGroupStore(
    (s) => s.senderKeyInstalledBumps.get(groupId) ?? 0,
  );

  const noopAsync = useCallback(async () => undefined, []);
  const noopMediaAsync = useCallback(async (_input: SendGroupMediaMessageInput) => undefined, []);
  const noopInvite = useCallback(
    async (): Promise<{ delivered: string[] }> => ({ delivered: [] }),
    [],
  );
  const noopSync = useCallback(() => {
    // idempotent no-op.
  }, []);

  const ready =
    currentUserId !== '' &&
    identityProvider !== null &&
    identityPub !== null &&
    sessionStore !== null &&
    prekeyStore !== null &&
    vaultPhase === 'open';

  const deps = useMemo<NormalGroupDeps>(
    () => ({
      currentUserId,
      identityProvider: identityProvider as IdentityKeyProvider,
      identityPub: identityPub as Uint8Array,
      sessionStore: sessionStore as SessionStore,
      prekeyStore: prekeyStore as PrekeyStore,
      now: Date.now,
      // P2-E Step 3-G · 비밀 그룹 · 메시지 저장 · store 스왑. use-normal-group
      // 내부에서 · messages · append/load/update · 는 · 이 · store 로 · 라우팅 ·
      // 정상 그룹 store 로는 · 새 · 메시지가 · 흘러 들어가지 않는다. 메타 (그룹
      // name · owner · member · 읽음) 는 · 여전히 · 정상 그룹 store · 정본.
      secretGroup: {
        groupId,
        messageStore: useSecretGroupMessageStore,
        ...(epochRoom && { epoch: getGroupEpochChat }),
      },
      // Phase D · Wire K_author 봉인 · 자기 group K_author bytes 조회.
      //
      // send 시 · 각 recipient · Sealed Sender wire 를 · Alice 자기 group K_author 로 ·
      // 한 번 더 봉인. 자기 group K_author 는 · useGroupKAuthorSessionStore · axis
      // (groupId, authorId=self). caller (useSecretGroupKAuthorHydration) 가 · 진입 시 ·
      // acquireMyGroupKAuthor · 로 · 캐시.
      ...(!epochRoom && {
        getMyGroupKAuthorBytes: (gid: string) =>
          useGroupKAuthorSessionStore.getState().peek(gid as GroupId, currentUserId as AuthorId)
            ?.bytes ?? null,
      }),
      // 로컬 group store 캐시가 비었을 때의 fan-out 폴백 (위 주석 참조).
      getServerMemberIds: () => serverMemberIds,
    }),
    // serverMemberIds 는 매 렌더 새 배열이라 key 문자열로 비교한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      currentUserId,
      identityProvider,
      identityPub,
      sessionStore,
      prekeyStore,
      groupId,
      epochRoom,
      serverMembersKey,
    ],
  );

  const noopSendMessage = useCallback(async (): Promise<string> => '', []);

  const wired = useNormalGroupWithDeps(groupId, deps);

  // 그룹 세션 부트스트랩 — 정상 그룹 wrapper 와 **같은 공용 훅**.
  //
  // 이게 없어서 초대받은 쪽이 자기 Sender Chain 을 영영 못 만들었고
  // (`own sender chain not yet initialized`), 로컬 meta 가 비어 fan-out 이 0명이
  // 됐다 (2026-08-06 실기기 · 비밀 그룹 발신/수신 양쪽 불통).
  // Rules of Hooks · ready 무관 항상 호출 · 내부에서 조건 gating.
  useGroupSessionBootstrap({
    groupId,
    currentUserId,
    serverMembers: serverMemberIds,
    identityProvider,
    identityPub,
    sessionStore,
    prekeyStore,
    ready,
    senderKeyBump: senderKeyBumpForGroup,
  });

  // 로컬 캐시가 아직 안 찼으면 서버 멤버로 대체한다.
  //
  // ⚠️ 이게 없으면 **방금 만든 비밀 그룹이 통째로 불통**이다. `useNormalGroup`
  // wrapper 에는 같은 폴백이 있는데 (`wired.members.length === 0 → serverMembers`)
  // 이 훅은 `useNormalGroupWithDeps` 를 직접 쓰므로 그 보호막 밖이었다.
  //
  // 첫 mount 시점에는 로컬 group store 가 비어 있어 `wired.members` 가 []다.
  // 그 상태로 아래 hydration 이 돌면:
  //   • GKEK fanout 이 0명 → 상대는 GKEK 을 못 받고
  //   • K_author relay 가 `recipient_ids: []` → **아무에게도 안 간다** (서버는
  //     시킨 대로 0명에게 relay 하고 200 을 준다 — 조용한 실패)
  // 그래서 상대는 내 ct_double 겉봉투를 열 키가 영영 없다. 실기기에서 "새로 만든
  // 비밀 그룹만 메시지가 안 간다" 로 나타났다 (2026-08-06). 이미 쓰던 그룹은
  // 로컬 캐시가 차 있어 멀쩡했다 — 그래서 "원래 잘 됐는데" 가 맞다.
  // 정본(봉인 GroupState → serverMemberIds) 우선. 로컬 캐시는 정본을 못 받았을
  // 때의 폴백이다 — 캐시는 개설 시점에 한 번 채워지고 나가기가 그것을 안 고치므로,
  // 캐시를 먼저 보면 인원수가 개설 시점에 영구히 고정된다(2026-08-19 제보).
  // 이 값은 헤더 "N명" 과 K_author hydration 의 수신자 목록 양쪽에 쓰인다 — 정확한
  // 쪽을 쓰는 것이 두 용도 모두에 맞다.
  const effectiveMembers = serverMemberIds.length > 0 ? serverMemberIds : wired.members;

  // P2-E K_author 라이프사이클 · 자기 PUT + 참여자 GET/WS · self-secret-groups 등록.
  // Rules of Hooks · ready 무관 · 항상 호출 · 내부에서 조건 gating.
  useSecretGroupKAuthorHydration({
    groupId,
    currentUserId,
    members: effectiveMembers,
    identityProvider,
    ready: ready && !epochRoom,
    modulePhase,
  });

  if (!ready) {
    // 어느 게이트가 닫혀 있는지 반드시 남긴다 — 이 fallback 은 sendMessage 를
    // 조용한 no-op 으로 바꿔 버려서, 사용자에겐 "아무 일도 안 일어남" 으로만
    // 보인다 (2026-08-06 실기기 · 로그 0 줄).
    console.warn(
      `[P2-E] useSecretGroup NOT READY · gid=${groupId} · user=${currentUserId !== ''} ` +
        `idp=${identityProvider !== null} idpub=${identityPub !== null} ` +
        `sess=${sessionStore !== null} prekey=${prekeyStore !== null} vault=${vaultPhase}`,
    );
    return {
      messages: [],
      // 미준비여도 헤더 "N명" 은 서버 멤버로 보여 준다 — 빈 값은 방이 깨진
      // 것처럼 보인다.
      members: serverMemberIds,
      // sendMessage 계약이 Promise<string>(messageId) — 미준비 fallback 은 빈 id.
      sendMessage: noopSendMessage,
      sendMediaMessage: noopMediaAsync,
      retryMessage: noopAsync,
      inviteMember: noopInvite,
      leaveGroup: noopAsync,
      markRead: noopSync,
    };
  }

  // 헤더 인원수·읽음 카운트도 같은 폴백을 쓴다 (위 effectiveMembers 주석 참고).
  return effectiveMembers === wired.members ? wired : { ...wired, members: effectiveMembers };
}
