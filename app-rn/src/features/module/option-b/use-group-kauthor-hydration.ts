/**
 * Option B · 비밀 그룹 · K_author · 마운트-시 · 능동 · 액션 · 훅.
 *
 * ## 역할 (2026-08-05 · 리팩터 · 후)
 *
 * sg_ · 그룹 · 화면이 · 마운트될 때마다 · 능동 · 액션 · 만 · 수행:
 *   1. self-secret-groups · store · addGroup (Hall detach · fan-out · 소스)
 *   2. 방장이면 · GKEK · idempotent · mint · + · 매 · mount · 멤버 · fanout (Gap C 방어)
 *   3. K_author · mint · + · seal · + · sign · + · 로컬 · wrap · 캐시 · + · relay · fanout
 *   4. 자기 · raw · K_author · 세션 · 스토어 · 캐시 · 채움 · + · DAO · pending · flush
 *
 * WSS · 인바운드 · 처리 · (`group_gkek_wrap_offered` · `group_kauthor_offered`) · 는
 * · 앱-레벨 · `group-kauthor-ws-subscriber.ts` · 로 · 이관. 이전 · 여기서 · per-group
 * -mount · 리스너 · 등록 · 했을 · 때 · 참여자 · 그 · sg_ · 화면 · 열지 · 않은 · 상태
 * · 프레임 · 드롭 · 문제.
 *
 * ## 서버 · relay-only 정합
 *
 * 서버는 · wrap · 저장 · 안 함 · 순수 · relay push · [[no-server-storage-kauthor]].
 * Alice · 재-mount · 시 · 재-relay · 오프라인 · 참여자 · 자연 · 복구.
 *
 * ## Fail-safe
 *
 * 모든 · module · 호출 · try/catch · not_connected · silent · 나머지 · console.warn.
 * hydration · 실패 · 방 진입 · 자체 · 막지 · 않음 · module · 재-attach · 시 · modulePhase
 * · 변화 · 훅 · 재실행 · 자동 · 복구.
 */

import { useEffect } from 'react';

import { ed25519 } from '@noble/curves/ed25519.js';

import { postGkekWrap, relayGroupAuthorKey } from '@/api/schemas/group-author-key';
import { toBase64 } from '@/crypto/encoding';
import type { IdentityKeyProvider } from '@/crypto/normal/identity/identity-key-provider';
import { bytesToBase64 } from '@/crypto/normal/prekeys';
import { getGroupOwnerPriv } from '@/features/chats/group-master-key-store';
import { useSecretGroupMessageStore } from '@/features/chats/secret-group-message-store-instance';

import { useGroupKAuthorSessionStore, type GroupId } from './group-kauthor-session-store';
import { requestGkek } from './gkek-request-signal';
import {
  GROUP_KAUTHOR_LOCKED_RECHECK_MS,
  lockedMemberAuthors,
  requestGroupKAuthors,
} from './group-kauthor-request-signal';
import { flushGroupPendingAndReload } from './group-kauthor-ws-subscriber';
import { getGroupSecretModuleClient } from './group-secret-module-provider';
import { useGroupKAuthorWrapCacheStore } from './group-kauthor-wrap-cache';
import { useKeyFlushReturns } from './k-author-background-flush';
import { fetchModuleIdentityPub } from './module-identity-api';
import { useSelfSecretGroupsStore } from './self-secret-groups-store';
import { SecretModuleRequestError, type AuthorId } from './types';

const KAUTHOR_SIG_TAG = 'P2E_KAUTHOR|';

/**
 * Signed payload · Ed25519(identity_priv). 서버 · 서명 검증 안 함 (relay-only)
 * · 수신자 앱이 · 로컬 검증. 규약 · `services/groups.py::build_kauthor_signed_message`
 * (Step 2 · 함수 삭제됐지만 · 규약 자체는 유지 · 클라 검증 · 동일).
 */
function buildSignedMessage(groupId: string, authorId: string, wrap: Uint8Array): Uint8Array {
  const prefix = new TextEncoder().encode(`${KAUTHOR_SIG_TAG}${groupId}|${authorId}|`);
  const out = new Uint8Array(prefix.byteLength + wrap.byteLength);
  out.set(prefix, 0);
  out.set(wrap, prefix.byteLength);
  return out;
}

export interface UseSecretGroupKAuthorHydrationParams {
  groupId: GroupId;
  currentUserId: string;
  members: string[];
  identityProvider: IdentityKeyProvider | null;
  ready: boolean;
  /** 모듈 세션 phase · re-attach 시 · 재실행 · 트리거. */
  modulePhase: string;
}

export function useSecretGroupKAuthorHydration(params: UseSecretGroupKAuthorHydrationParams): void {
  const { groupId, currentUserId, members, identityProvider, ready, modulePhase } = params;
  // 뒤에서 30초 비운 키를 앞으로 온 뒤 다시 얻는다.
  const flushReturns = useKeyFlushReturns((s) => s.count);
  const memberKey = members.slice().sort().join(',');

  // self-secret-groups · 참여 등록 ── Hall detach revoke fan-out 의 대상 목록.
  //
  // ⚠️ unmount 에서 제거하지 않는다 (2026-08-06 fix). 이 목록의 의미는 "내가
  // 참여 중인 비밀 그룹" 이지 "지금 화면에 띄운 방" 이 아니다. 예전엔 unmount
  // cleanup 이 removeGroup 을 호출해서 두 가지가 깨졌다:
  //   • 자석을 떼도 그 방을 보고 있지 않으면 revoke fan-out 대상에서 빠져
  //     상대 화면에서 내 메시지가 안 가려졌다 (use-secret-module-bootstrap 의
  //     Hall detach 핸들러가 이 store 의 snapshot 을 순회한다)
  //   • 저장 라우팅이 이 목록을 보고 있어 비밀 그룹 평문이 정상 DB 로 샜다
  //     (라우팅은 groupId 접두 기준으로 이전 · normal-group-subscription.ts)
  //
  // 실제 제거 지점은 방 나가기·폭파 (`purgeSecretRoomLocal`) 와 로그아웃이다.
  useEffect(() => {
    if (!ready || groupId === '') return;
    useSelfSecretGroupsStore.getState().addGroup(groupId, members);
    // memberKey · 로 · 배열 · 실제 · 변화만 · 감지.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupId, ready, memberKey]);

  // 능동 · 액션 · 방장 · GKEK · mint + 멤버 · fanout · + · K_author · seal · relay · + · self · acquire.
  useEffect(() => {
    if (!ready || groupId === '' || currentUserId === '' || identityProvider === null) return;
    if (modulePhase !== 'ready') return;
    void (async () => {
      const client = getGroupSecretModuleClient();

      const isOwner = await tryMintOwnerGkek(client, groupId);
      if (isOwner) {
        await fanoutGkekToMembers(client, groupId, currentUserId, members);
      }

      const kauthorReady = await sealAndRelayKAuthor(
        client,
        groupId,
        currentUserId,
        members,
        identityProvider,
      );
      if (!kauthorReady) {
        // ⚠️ 여기서 그냥 끝내면 멤버는 **영영** 발신하지 못한다 (2026-08-17 실측).
        //
        // 실패의 지배적 원인은 "내 GKEK 가 없다" 다. GKEK 는 방장이 일방적으로
        // relay 하는데 서버가 저장하지 않아(`POST /groups/{gid}/gkek_wrap` ·
        // 오프라인 큐 없음) 그 순간 접속해 있지 않으면 사라지고, 방장 앱의
        // 재-fanout 은 **방장이** 그 방을 열었을 때만 돈다. 멤버에게는 달라고
        // 요청할 방법이 하나도 없었다.
        //
        // 방장이 아닐 때만 요청한다 — 방장이 자기 GKEK 를 못 만드는 건 요청으로
        // 풀 문제가 아니다(모듈 미배선 등, 위 `tryMintOwnerGkek` 이 이미 보고한다).
        if (!isOwner) requestGkek(groupId);

        // ⚠️ **여기서 return 하지 않는다** (2026-09-27 · emulator-5554 실측).
        //
        // seal+relay 실패는 "**남이** 내 글을 못 읽는다" 이지 "**내가** 못 보낸다"
        // 가 아니다. 두 일은 필요한 것이 다르다 — relay 는 GKEK 로 감싸야 하지만,
        // self K_author 획득(0x58)은 group slot 만 읽고 GKEK 를 보지 않는다
        // (`requireGkek` 은 seal · unwrap · wrapGkekForPeer 에만 있다).
        //
        // 그런데 예전에는 여기서 통째로 빠져나가 아래 `acquireSelfKAuthorAndFlush`
        // 까지 건너뛰었다. 그러면 키는 모듈에 있는데 **앱 RAM 캐시가 빈 채로 남아**,
        // DAO 의 `lookupKAuthor` 가 null 을 보고 발신이 `kauthor_missing_self` 로
        // 죽는다. GKEK 가 뒤늦게 도착해도(`installGkek`) 이 effect 를 다시 돌리는
        // 트리거가 없어서, 방을 나갔다 들어오거나 deps 가 우연히 바뀔 때까지
        // 전송이 막혔다 — 사용자에게는 "가끔 안 보내진다" 로만 보였다.
        //
        // 모듈이 정말 없으면 아래 호출이 `not_connected` 를 조용히 삼키고 캐시는
        // 빈 채로 남는다. 즉 이 변경은 fail-closed 를 풀지 않는다.
      }

      await acquireSelfKAuthorAndFlush(groupId, currentUserId);
      // 남의 키가 비어 있으면 달라고 한다 (2026-10-21). 작성자들은 **자기가** 이 방을 열 때만
      // 다시 뿌리므로, 앱을 다시 켠 내 쪽에서 당기지 않으면 그 사람들 메시지가 계속 잠긴다.
      const sessions = useGroupKAuthorSessionStore.getState();
      const missing = members.filter(
        (m) => m !== currentUserId && sessions.peek(groupId, m as AuthorId) === null,
      );
      if (missing.length > 0) requestGroupKAuthors(groupId, Date.now(), missing);
    })();
  }, [ready, modulePhase, groupId, currentUserId, memberKey, identityProvider, flushReturns]); // eslint-disable-line react-hooks/exhaustive-deps

  // 방을 열어 둔 동안 남의 잠긴 메시지가 남아 있으면 주기적으로 다시 달라고 한다 (2026-10-21 ·
  // 2차 QA: 몇 번의 다시 요청이 끝난 뒤엔 방을 나갔다 들어오기 전까지 6분 넘게 잠긴 채였다).
  useEffect(() => {
    if (!ready || groupId === '' || currentUserId === '' || modulePhase !== 'ready') return;
    const timer = setInterval(() => {
      const rows = useSecretGroupMessageStore.getState().messagesByGroup.get(groupId);
      const locked = lockedMemberAuthors(rows, members, currentUserId);
      if (locked.length > 0) requestGroupKAuthors(groupId, Date.now(), locked);
    }, GROUP_KAUTHOR_LOCKED_RECHECK_MS);
    return () => clearInterval(timer);
  }, [ready, modulePhase, groupId, currentUserId, memberKey]); // eslint-disable-line react-hooks/exhaustive-deps
}

// ─── 서브 · 액션 ─────────────────────────────────────────────

/**
 * 방장 · 판정 · + · GKEK · idempotent · mint. `getGroupOwnerPriv` · non-null · = · 방장
 * (P2-B Step 2 · owner · priv · 는 · owner · 폰만 · 저장). 참여자는 · null · skip · false.
 */
async function tryMintOwnerGkek(
  client: ReturnType<typeof getGroupSecretModuleClient>,
  groupId: GroupId,
): Promise<boolean> {
  let ownerPriv: Uint8Array | null = null;
  try {
    ownerPriv = await getGroupOwnerPriv(groupId);
    if (ownerPriv === null) return false;
    await client.mintGkek(groupId);
    return true;
  } catch (err) {
    if (err instanceof SecretModuleRequestError && err.kind === 'not_connected') {
      warnDev(`owner mintGkek · module not wired · gid=${groupId}`);
      return ownerPriv !== null; // owner · 판정 · 은 · 성공 · 다만 · mint · skip.
    }
    console.warn(`[P2-E] owner mintGkek · FAILED · gid=${groupId} ·`, err);
    return ownerPriv !== null;
  } finally {
    if (ownerPriv !== null) ownerPriv.fill(0);
  }
}

/**
 * 방장 · 매 · mount · 멤버 · GKEK · fanout · 재-push · (Gap C · 방어). idempotent ·
 * installGkek · 이미 · 받은 · 멤버 · 덮어씀 · 동일값. 참여자가 · 이전 · WSS · 프레임 ·
 * 놓친 · 시나리오 · 자연 · 복구.
 *
 * 개별 · 멤버 · 실패 · skip · 모듈 · 미배선 · 시 · 이후 · 멤버 · 도 · 실패 · 자명 · break.
 */
export async function fanoutGkekToMembers(
  client: ReturnType<typeof getGroupSecretModuleClient>,
  groupId: GroupId,
  currentUserId: string,
  members: string[],
): Promise<void> {
  for (const memberId of members) {
    if (memberId === currentUserId) continue;
    try {
      const peerModulePub = await fetchModuleIdentityPub(memberId);
      if (peerModulePub === null || peerModulePub.length !== 32) continue;
      const peerX25519Pub = ed25519.utils.toMontgomery(peerModulePub);
      const wrappedGkek = await client.wrapGkekForPeer(groupId, peerX25519Pub);
      await postGkekWrap(groupId, {
        recipient_id: memberId,
        wrapped_gkek_base64: toBase64(wrappedGkek),
      });
    } catch (err) {
      if (err instanceof SecretModuleRequestError && err.kind === 'not_connected') return;
      warnDev(
        `owner GKEK fanout · per-member · non-fatal · gid=${groupId} member=${memberId}`,
        err,
      );
    }
  }
}

/**
 * K_author · mint · idempotent · + · GKEK · 로 · seal · + · Ed25519 · sign · + · 로컬
 * · wrap · 캐시 · + · 서버 · relay · fanout. 성공 · true · 실패 · false · 반환.
 */
/**
 * 내 그룹 K_author 를 GKEK 로 봉인해 멤버들에게 다시 뿌린다.
 *
 * 방 화면 마운트에서도 부르고, **모듈을 다시 붙였을 때 전 그룹에 대해서도** 부른다
 * (`use-secret-module-bootstrap`). 후자가 없으면 그 방 화면을 열기 전까지 상대
 * 화면이 잠긴 채 남는다 — 1:1 은 서버가 `restore_kauthor` 를 밀어 상대가 알아서
 * 재획득하는데, 그룹 축에는 그 대칭이 없어서 "1:1 은 바로 풀리는데 그룹만 안
 * 풀린다" 가 됐다 (2026-08-07).
 *
 * MINT 는 양쪽 모두 멱등이라 키가 회전하지 않는다 — 같은 wrap 이 다시 나가고,
 * 상대는 예전 메시지를 그대로 다시 연다.
 */
export async function sealAndRelayKAuthor(
  client: ReturnType<typeof getGroupSecretModuleClient>,
  groupId: GroupId,
  currentUserId: string,
  members: string[],
  identityProvider: IdentityKeyProvider,
): Promise<boolean> {
  try {
    await client.mintGroupKAuthor(groupId);
    const wrap = await client.sealGroupKAuthorUnderGkek(groupId);
    const signedMsg = buildSignedMessage(groupId, currentUserId, wrap);
    const signature = await identityProvider.sign(signedMsg);
    useGroupKAuthorWrapCacheStore.getState().setWrap(groupId, wrap, signature);
    const recipientIds = members.filter((m) => m !== currentUserId);
    if (recipientIds.length === 0) {
      // 0명에게 relay 하면 서버는 시킨 대로 0명에게 보내고 200 을 준다. 겉보기엔
      // 성공이지만 상대는 내 겉봉투를 열 키를 영영 못 받는다 — 새로 만든 비밀
      // 그룹이 통째로 불통이던 원인이 이거였다 (2026-08-06). 조용히 넘기지 않는다.
      console.warn(
        `[P2-E] self K_author relay · 수신자 0명 · gid=${groupId} · 멤버 목록이 비었다 · 상대는 내 메시지를 못 읽는다`,
      );
    }
    await relayGroupAuthorKey(groupId, {
      wrap_base64: bytesToBase64(wrap),
      signature_base64: bytesToBase64(signature),
      recipient_ids: recipientIds,
    });
    return true;
  } catch (err) {
    if (err instanceof SecretModuleRequestError && err.kind === 'not_connected') {
      warnDev(`self K_author relay · module not wired · gid=${groupId}`);
      return false;
    }
    console.warn(`[P2-E] self K_author relay · FAILED · gid=${groupId} ·`, err);
    return false;
  }
}

/**
 * 자기 · raw · K_author · 획득 (0x58) · store · 캐시 · 채움 · + · DAO · pending
 * · queue · self · 항목 · 재시도. 자기 · sendMessage · 가 · hydration · 완료 · 전에
 * · 시도 · SecretGroupInsertError('kauthor_missing_self') · 던진 · row · 재봉인 · 재삽입.
 */
async function acquireSelfKAuthorAndFlush(groupId: GroupId, currentUserId: string): Promise<void> {
  try {
    await useGroupKAuthorSessionStore.getState().acquireMyGroupKAuthor(groupId, currentUserId);
    await flushGroupPendingAndReload(groupId, currentUserId);
  } catch (err) {
    if (err instanceof SecretModuleRequestError && err.kind === 'not_connected') {
      warnDev(`self acquireMyGroupKAuthor · module not wired · gid=${groupId}`);
      return;
    }
    console.warn(`[P2-E] self acquireMyGroupKAuthor · FAILED · gid=${groupId} ·`, err);
  }
}

/** __DEV__ 게이팅 · console.warn. 프로덕션 빌드 · 조용. */
function warnDev(message: string, err?: unknown): void {
  if (typeof __DEV__ !== 'undefined' && __DEV__) {
    if (err !== undefined) {
      // eslint-disable-next-line no-console
      console.warn(`[P2-E] ${message} ·`, err);
    } else {
      // eslint-disable-next-line no-console
      console.warn(`[P2-E] ${message}`);
    }
  }
}
