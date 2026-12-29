/**
 * Option B · Secret Chat · 1:1 파이프라인 훅 · 정상 채팅 훅 재사용 wrapper.
 *
 * ## 의존성 · 소스 (Slice 10 · Option A · § 7 · chain_state · vault 이관)
 *
 * `useNormalConversationWithDeps` (정상 채팅 실기기 검증 완료) 를 · 그대로 · 델
 * 리게이트. 차이는 · **의존성 소스** 뿐:
 *   - **SessionStore (chain_state)** · `useSecretVaultStore.sessionStore` · K_seal
 *     · 파생 · `binu-secret-sessions.db` · **정본 § 7 준수** · Ratchet 상태 · 정상
 *     채팅과 · 완전 · 분리 · 정상 세션 · 유출 · 시 · 비밀 세션 · 안전 (F6 세션 격리).
 *   - **PrekeyStore** · `useCryptoStore.prekeyStore` · **공유 유지** (Phase 1 실용).
 *     이유:
 *       1. Signal · X3DH · 서버 REST 계약 · 사용자당 · 프리키 번들 · 하나 · 표준.
 *          컨텍스트 별 · 이원화 시 · 서버 API · 확장 · 필요 (해결 B) · Phase 1 스코프
 *          초과. Signal · 표준 · 계약 · 유지 · 우선.
 *       2. Phase 1 · identity_priv · 폰 · Keystore · 이므로 · Prekey · vault · 봉인은
 *          · defense-in-depth · 이론적 겹침 · 실 방어 이득 · 0 (X3DH · DH2 · identity
 *          · 필수 · Prekey · 만으로는 · 사칭 불가).
 *       3. Phase 2 · identity_priv · 모듈 이관 · 시 · Prekey · 도 · vault · 로 · 이관
 *          하면 · 서버 · 무변경 · § 6 · 완전 준수 · 도달 (자연 로드맵).
 *   - **identityProvider · identityPub** · `useCryptoStore` · 공유 (AndroidKeyStore
 *     · Ed25519). Phase 2 · identity_priv · 모듈 이관 · 시 · 이 · wrapper · 를 · 모듈
 *     backed provider · 로 · 교체.
 *
 * ## P2-CD Step 5 · peer 축 재배선 (2026-08-03)
 *
 * 원 · 시그니처 · `(conversationId, peerUserId)` · → · `(peerUserId)`. 비밀 1:1 · 서버 방
 * 개념 · 폐기 (계획서 § P2-CD). 방 id · 라우팅 slot · 은 · peerUserId · 이므로 · 하나로
 * 통합. Ratchet · storageKey · secretConversation.conversationId · 슬롯 · 값 · 도 · peerUserId
 * (WS · frame · 필드 이름 · 은 · Step 6 · 이후 · 정리).
 *
 * ## 수신 · 파이프라인 · 라우팅
 *
 * `useNormalMessageSubscription` 이 · WS 프레임의 · `serverConversationId` · 유무로
 * · 어느 · SessionStore · 를 · 사용해 · decode 할지 · 분기. 즉:
 *   - `conversation_id === null` · 정상 채팅 · `useCryptoStore.sessionStore` 사용
 *   - `conversation_id !== null` · 비밀 채팅 · `useSecretVaultStore.sessionStore` 사용
 * 하나의 · WS 구독 · 두 · store · 라우팅 · 프로토콜 · 계약 · 무변경 · Signal · 봉투
 * · 완전 · 동일. 원 · roomId · 슬롯 · 은 · Step 6 · 후 · peer 축 · 필드로 정리 예정.
 *
 * ## 준비 조건
 *
 * `SecretModuleGate` 안에서만 · 렌더되도록 · 배치. 하위 조건:
 *   - Auth · currentUserId · != ''
 *   - Crypto · identityProvider · identityPub · 준비
 *   - Vault · phase='open' · vaultSessionStore · 게시됨 (chain_state 저장 대상)
 *   - Prekey · useCryptoStore.prekeyStore · 준비 (X3DH · init/respond 재료)
 *
 * 하나라도 · 안 되면 · noop 스텁 · 정상 렌더 · 전송만 · 조용히 · 무시. Gate 가
 * · 상위에서 · 잠금 UX 를 · 이미 · 그리고 있으므로 · 여기선 · 안전 fallback.
 */

import { useCallback, useEffect, useMemo } from 'react';

import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import type { PrekeyStore } from '@/crypto/normal/prekeys';
import type { SessionStore } from '@/crypto/normal/session-store';
import { fetchIdentityPub } from '@/features/chats/normal-message-api';
import { useSecretSignalMessageStore } from '@/features/chats/secret-signal-message-store-instance';
import {
  useNormalConversationWithDeps,
  type NormalConversationDeps,
  type UseNormalConversationResult,
} from '@/features/chats/use-normal-conversation';
import { useAuthStore } from '@/store/auth-store';
import { useCryptoStore } from '@/store/crypto-store';

import { clearActiveSecretRoom, setActiveSecretRoom } from './active-secret-room';
import { useKeyFlushReturns } from './k-author-background-flush';
import { useKAuthorSessionStore } from './k-author-session-store';
import { kauthorRelayDispatcher } from './kauthor-relay-dispatcher';
import { fetchModuleIdentityPub } from './module-identity-api';
import { useSecretModuleStore } from './secret-module-store';
import { getSecretModuleClient } from './secret-module-provider';
import { useSecretVaultStore } from './secret-vault-store';
import type { AuthorId, ConversationId } from './types';

/**
 * Secret Chat 1:1 파이프라인 훅.
 *
 * ## 두 축을 받는다 (방장별 방 분리 · 6단계)
 *
 * - `roomId` — `secretDirectRoomId(방장, 상대)`. **저장 · K_author · 읽음 커서 ·
 *   재실 신호**가 전부 이 축이다. 같은 상대와 방이 둘이라 peer 로는 못 가른다.
 * - `peerUserId` — 상대 username. **Signal 세션 · 서버 라우팅(peer 축 신호 ·
 *   prekey 조회)** 이 이 축이다. 방을 나눠도 세션은 공유한다 (수신 시 세션을 열기
 *   전엔 방을 알 수 없어 나눌 수 없고, Double Ratchet 은 공유해도 순서가 안 꼬인다).
 *
 * 두 축을 섞으면 조용히 깨진다: 방 id 를 서버 peer 슬롯에 넣으면 없는 사용자로
 * 라우팅되고, peer 를 K_author 축에 넣으면 두 방이 같은 키를 공유해 한 방을
 * 폭파할 때 다른 방까지 죽는다.
 */
export function useSecretConversation(
  roomId: string,
  peerUserId: string,
): UseNormalConversationResult {
  const currentUserId = useAuthStore((s) => s.username);

  const identityProvider = useCryptoStore((s) => s.identityProvider);
  const identityPub = useCryptoStore((s) => s.identityPub);

  // Slice 10 · Option A · § 7 · chain_state · vault 이관.
  // SessionStore · vault (`useSecretVaultStore`) · K_seal · 파생 · 정상 세션과 · 완전
  // 분리 · Ratchet · chain state · F6 세션 격리 · 달성.
  // PrekeyStore · 공유 유지 (useCryptoStore) · 이유는 · 파일 상단 · docstring 참고
  // (Signal · X3DH · 서버 계약 · 사용자당 · 프리키 하나 · 표준 유지 · Phase 2 · 자연
  // 로드맵). vaultPhase !== 'open' 이면 · vault SessionStore 는 · null · noop 반환.
  const sessionStore = useSecretVaultStore((s) => s.sessionStore);
  const prekeyStore = useCryptoStore((s) => s.prekeyStore);
  const vaultPhase = useSecretVaultStore((s) => s.phase);
  /**
   * 모듈 BLE 세션 phase — 아래 K_author 재획득 effect 의 **재실행 트리거**.
   *
   * `ready`(vault + 스토어) 에는 일부러 넣지 않는다. 그건 화면을 그릴 수 있는가에 대한
   * 판정이라, 모듈이 잠깐 끊겼다고 스레드를 통째로 미준비로 되돌리면 화면이 깜빡인다.
   * 재획득만 다시 돌리면 된다.
   */
  const modulePhase = useSecretModuleStore((s) => s.phase);
  // 뒤에서 30초 비운 키를 앞으로 온 뒤 다시 얻는다.
  const flushReturns = useKeyFlushReturns((s) => s.count);

  const noopAsync = useCallback(async () => {
    // 미준비 · 조용히 · 무시.
  }, []);
  const noopSendMessage = useCallback(async (): Promise<string> => {
    // sendMessage · 계약 · Promise<string> · 미준비 · fallback · 빈 · id · 반환.
    //
    // ⚠️ release 에서도 남긴다. 이 fallback 은 throw 하지 않으므로 호출부는 전송이
    // 성공한 것과 구분할 수 없고, 입력창은 이미 비워진 뒤다 — 사용자에겐 "보냈는데
    // 양쪽 어디에도 안 뜬다" 로만 보이고 로그엔 흔적이 전혀 없었다. 어떤 전제가
    // 깨져서 미준비인지까지 찍어야 다음 재현에서 원인을 바로 짚을 수 있다.
    const missing = [
      currentUserId === '' && 'currentUserId',
      peerUserId === '' && 'peerUserId',
      roomId === '' && 'roomId',
      identityProvider === null && 'identityProvider',
      identityPub === null && 'identityPub',
      sessionStore === null && 'sessionStore',
      prekeyStore === null && 'prekeyStore',
      vaultPhase !== 'open' && `vaultPhase=${vaultPhase}`,
    ].filter((v): v is string => typeof v === 'string');

    console.warn(
      `[secret-e2ee] sendMessage NOOP · 미준비로 전송이 조용히 버려졌다 · peer=${peerUserId} · 미충족=${missing.join(',')}`,
    );
    return '';
  }, [
    currentUserId,
    peerUserId,
    roomId,
    identityProvider,
    identityPub,
    sessionStore,
    prekeyStore,
    vaultPhase,
  ]);
  const noopMediaAsync = useCallback(async () => {
    // 미준비 · 조용히 · 무시.
  }, []);
  const noopSync = useCallback(() => {
    // idempotent no-op.
  }, []);

  const ready =
    currentUserId !== '' &&
    peerUserId !== '' &&
    roomId !== '' &&
    identityProvider !== null &&
    identityPub !== null &&
    sessionStore !== null &&
    prekeyStore !== null &&
    vaultPhase === 'open';

  const deps = useMemo<NormalConversationDeps>(
    () => ({
      currentUserId,
      identityProvider: identityProvider as IdentityKeyProvider,
      identityPub: identityPub as Uint8Array,
      sessionStore: sessionStore as SessionStore,
      prekeyStore: prekeyStore as PrekeyStore,
      identityLookup: fetchIdentityPub, // 상대 identity_pub · 서버에서 · 조회.
      now: Date.now,
      // 저장 축 = **방 id**. 수신측도 ct_double v3 헤더의 방 id 로 같은 키에
      // 떨어뜨리므로 (`normal-message-ws` 의 storageConversationId) 두 방의 메시지가
      // 섞이지 않는다.
      secretConversation: {
        conversationId: roomId,
        messageStore: useSecretSignalMessageStore,
      },
      // Phase D · Wire K_author 봉인 · 자기 K_author bytes 조회.
      //
      // send 시 · Signal Sealed Sender wire 를 · Alice 자기 K_author 로 · 한 번 더 봉인.
      // Alice 자기 K_author 는 · 이 훅 진입 시 · acquireMyKAuthor · 로 · 캐시 · (self-mint
      // + BLE Char 3 GET_KAUTHOR). 캐시 miss (자석 뗌 · BG flush · 등) 시 · send 실패 처리.
      //
      // K_author 축은 (authorId, conversationId) · 내 것은 (author=currentUserId,
      // conversation=**방 id**) 로 저장된다 (`deriveKAuthorConversationId`).
      // 인자는 파이프라인이 `secretConversation.conversationId` 를 그대로 넘긴다.
      getMyKAuthorBytes: (conversationId) => {
        const cached = useKAuthorSessionStore
          .getState()
          .peek(currentUserId as AuthorId, conversationId as ConversationId);
        return cached?.bytes ?? null;
      },
    }),
    [currentUserId, identityProvider, identityPub, sessionStore, prekeyStore, roomId],
  );

  // Rules of Hooks · ready 무관 · 항상 · 같은 순서로 호출.
  // 첫 인자(=대화 id · 저장/읽음 축)는 방 id · 둘째(=peer 축)는 상대 username.
  const wired = useNormalConversationWithDeps(roomId, peerUserId, deps);

  // 지금 보고 있는 대화를 릴레이 dispatcher 에 알린다. `restore_kauthor` 는 그 상대와의
  // 관련 슬롯 목록을 실어 오는데, 서버가 준 순서대로 왕복하면 화면의 대화가 목록 끝일
  // 때 앞의 대화들이 끝나야 잠금이 풀린다 (대상당 최대 15초). 이 힌트로 화면의 대상을
  // 맨 앞에 세워 체감 지연을 대상 개수와 무관하게 만든다.
  // 순서 힌트일 뿐 · 보안 결정에 쓰지 않는다 (active-secret-room docstring 참고).
  useEffect(() => {
    if (roomId === '') return;
    // 축은 **방 id** — `restore_kauthor` 스윕이 정렬에 쓰는 값이 K_author 축이다.
    setActiveSecretRoom(roomId);
    return () => clearActiveSecretRoom(roomId);
  }, [roomId]);

  // K_author · RAM 캐시 · 재-hydrate · 대화 재진입 시.
  // useKAuthorSessionStore · Zustand · 메모리 · 앱 종료 시 소실. 진입 시 · 자기 ·
  // 상대 · 둘 다 · 재획득 · 필요.
  //   - 자기 K_author · 로컬 · BLE · op · 0x30 · GET_KAUTHOR · 모듈 · NVS · 에서 · 캐시.
  //     없으면 · 자기 · 로컬 · 메시지 · 봉인 · 실패 · `kauthor_missing_self`.
  //   - 상대 K_author · 서버 · relay · 왕복 · (INIT → SERVE → ACCEPT) · 없으면 · 상대
  //     · 과거 · 메시지 · DB · 로드 · 시 · lookupKAuthor · null · locked · UI.
  //
  // ⚠️ **모듈을 뗐다 다시 붙였을 때도 여기가 다시 돌아야 한다.** 예전엔 `ready` 만
  // 봤는데 그건 vault/스토어 판정이라 모듈이 끊겼다 붙어도 값이 그대로였다. 그래서
  // 재부착 후에도 상대 K_author 를 다시 받아오지 않아, 상대 메시지가 🔒 로 굳은 채
  // **방을 나갔다 들어와야만** 풀렸다(옛 주석이 "Bob 방 재진입 · 자연 복구" 라고
  // 적어 둔 그 동작이다). `modulePhase` 를 트리거로 넣어 재부착 즉시 복구한다.
  // 이미 캐시에 있으면 `peek` / `acquire*` 가 곧바로 반환하므로 왕복은 늘지 않는다.
  useEffect(() => {
    if (!ready) return;
    // 모듈이 붙어 있어야 BLE op(민팅 · GET_KAUTHOR)이 나간다. 끊긴 동안은 건너뛰고,
    // 다시 ready 가 되는 순간 이 effect 가 재실행된다.
    if (modulePhase !== 'ready') return;
    void (async () => {
      // ⚠️ 자기 K_author 는 **개설한 사람만** 민팅돼 있었다 — `mintKAuthor` 호출부가
      // `use-start-secret-conversation.ts`(개설 흐름) 한 곳뿐이라, 초대받아 들어온
      // 쪽은 자기 K_author 가 없어 `kauthor_missing_self` 로 **영원히 못 보냈다**
      // (비밀채팅이 사실상 단방향). 진입 시 없으면 만든다.
      //
      // MINT 는 양쪽 모두 멱등이라 재진입해도 키가 회전하지 않는다:
      //   firmware  k_author.c → "already exists" 면 그대로 OK 반환
      //   mock      myKAuthors.has(conversationId) 면 noop
      //
      // 다만 **이미 내 K_author 를 들고 있으면 건너뛴다.** 들고 있다는 것은 모듈
      // 안에 그 키가 있다는 증거라 MINT 는 확실히 no-op 인데, 그 no-op 도 BLE
      // 왕복이다. 링크가 하나뿐이라 이 왕복이 상대의 재획득 요청 앞에 줄을 서서,
      // 잠근 방에 다시 들어와도 상대 화면이 바로 안 풀리는 원인이 됐다
      // (2026-08-07). 캐시가 비었으면 예전처럼 민팅한다.
      const alreadyMine =
        useKAuthorSessionStore
          .getState()
          .peek(currentUserId as AuthorId, roomId as ConversationId) !== null;
      if (!alreadyMine) {
        try {
          await getSecretModuleClient().mintKAuthor(roomId);
        } catch (err) {
          console.warn('[option-b] mintKAuthor · on-enter · FAILED · room:', roomId, err);
        }
      }
      // 자기 K_author · cache hit · 즉시 반환 · miss · BLE 왕복. 성공 시 ·
      // loadConversation · 명시 재실행 · rowToMessage · A · 자기 · 메시지 · 재-decrypt ·
      // UI · rerender. 이 없이는 · BG 30s · flushAll · 후 · 재진입 시 · A · 자기 ·
      // 메시지 · 도 · locked · 표시.
      try {
        await useKAuthorSessionStore.getState().acquireMyKAuthor(roomId, currentUserId);
        await useSecretSignalMessageStore.getState().loadConversation(roomId);
      } catch (err) {
        // release 에서도 남긴다 — 실패하면 자기 메시지 봉인이 안 돼 전송이 막힌다.
        console.warn('[option-b] acquireMyKAuthor · on-enter · FAILED · room:', roomId, err);
      }
    })();
    // 상대 K_author · cache hit · 즉시 반환 · miss · server relay 왕복 · 상대 module
    // identity_pub · 은 · 서버에서 · GET · 서명 · 검증에 · 사용.
    (async () => {
      try {
        // K_author 축 = **방 id** (6단계). 상대 K_author 도 (author=상대,
        // conversation=방 id) 로 저장/조회한다 — 축이 대칭이 됐다. wire
        // `peer_user_id` 슬롯과 모듈 NVS 슬롯 해시도 같은 값이어야 상대의 mint 와
        // 내 request 가 같은 슬롯에 hit 한다.
        const cached = useKAuthorSessionStore
          .getState()
          .peek(peerUserId as AuthorId, roomId as ConversationId);
        if (cached !== null) return;
        const peerModulePub = await fetchModuleIdentityPub(peerUserId);
        if (peerModulePub === null) {
          if (typeof __DEV__ !== 'undefined' && __DEV__) {
            console.warn(
              '[option-b] acquireRemoteKAuthor · on-enter · peer module not registered · skip · peer:',
              peerUserId,
            );
          }
          return;
        }
        await useKAuthorSessionStore.getState().acquireRemoteKAuthor({
          authorId: peerUserId as AuthorId,
          conversationId: roomId as ConversationId,
          authorIkPub: peerModulePub,
          sendToServer: (payload) => kauthorRelayDispatcher.requestRemoteKAuthor(payload),
        });
        // K_author · 신선 캐시 · 획득 · 후 · 이미 · Map · 에 · locked · 상태 · 로 ·
        // 로드된 · 상대 · 과거 · 메시지 · 재-decrypt · 필요. rowToMessage · 는 · load
        // 시점에만 · lookupKAuthor · 실행 · 캐시 · 변화 · 자동 · 반영 · 안 함. 여기서
        // · loadConversation · 명시 호출 · Map · 재-hydrate.
        await useSecretSignalMessageStore
          .getState()
          .loadConversation(roomId)
          .catch((err: unknown) => {
            if (typeof __DEV__ !== 'undefined' && __DEV__) {
              console.warn(
                '[option-b] on-enter · re-load after acquireRemoteKAuthor · FAILED',
                err,
              );
            }
          });
      } catch (err) {
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.warn(
            '[option-b] acquireRemoteKAuthor · on-enter · FAILED · peer:',
            peerUserId,
            err,
          );
        }
      }
    })();
  }, [ready, modulePhase, currentUserId, peerUserId, roomId, flushReturns]);

  if (!ready) {
    return {
      messages: [],
      sendMessage: noopSendMessage,
      sendMediaMessage: noopMediaAsync,
      retryMessage: noopAsync,
      markRead: noopSync,
    };
  }

  return wired;
}
