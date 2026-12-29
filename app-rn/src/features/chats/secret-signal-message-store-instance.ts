/**
 * App-wide `SecretSignalMessageStore` singleton · Phase 2 · K_author 재봉인.
 *
 * 비밀 채팅용 · Signal Protocol 로컬 메시지 zustand · singleton. 정상 채팅용
 * `useNormalSignalMessageStore` 와 · 파일 · 키 · Map 이 · 완전 분리되어 · 두 방
 * 의 히스토리가 · 서로에게 · 노출되지 않는다.
 *
 * ## Phase 2 · K_author lookup 주입
 *
 * DAO 부트스트랩 시 · `selfUserId` + `lookupKAuthor` 를 · 반드시 넘겨야 한다.
 * `lookupKAuthor` 는 · `useKAuthorSessionStore.getState().peek(authorId, roomId)
 * ?.bytes ?? null` 형태로 · 감싼 · 순수 함수. store 참조를 · DAO 안에 · 직접
 * import 하지 않는 이유는 · 테스트 격리 · 순환 참조 회피.
 *
 * ## WS 라우팅 (subscription 층)
 *   • WS 프레임의 · `conversation_id === null` → `useNormalSignalMessageStore`.
 *   • `conversation_id !== null` → **이 store** · storage 키 = conversation_id.
 *
 * 로그아웃 · `purgeSecretSignalPersistence()` 는 · rows wipe + 파일 삭제 · best-effort.
 */

import { useKAuthorSessionStore } from '@/features/module/option-b/k-author-session-store';
import type { AuthorId, ConversationId } from '@/features/module/option-b/types';

import {
  createNormalSignalMessageStore,
  type NormalSignalMessageStoreState,
} from './normal-signal-message-store';
import { ROOM_PAGE_SIZE } from './message-page';
import { useSecretPeerConversationsStore } from './secret-peer-conversations-store';
import { serializeSecretMessageStoreLifecycle } from './secret-message-store-lifecycle';
import {
  InMemorySecretSignalMessageDao,
  type KAuthorLookup,
  type SecretSignalMessageDao,
  deleteSecretSignalMessageDatabase,
  sqliteSecretSignalMessageDaoIfEncrypted,
} from './secret-signal-message-db';

/**
 * 앱 전역 · zustand 인스턴스. `useSecretSignalMessageStore.getState()` 로 · 접근.
 * 쪽 단위로 읽는다 — 행마다 K_author 로 풀어야 해서 방 전체를 읽으면 쌓인 방이 느려진다
 * (`message-page`).
 */
export const useSecretSignalMessageStore = createNormalSignalMessageStore({
  pageSize: ROOM_PAGE_SIZE,
});

export type { NormalSignalMessageStoreState as SecretSignalMessageStoreState };

/**
 * 기본 K_author lookup · 프로덕션에서는 이 함수를 사용. 테스트에서는 · caller
 * 가 직접 `bindSecretSignalMessageDao({ lookupKAuthor: customLookup, ... })` 로
 * override 하면 · zustand 세션 스토어와 · 무관하게 동작.
 *
 * Step 5 (2026-08-03) · 원 · roomId · → · conversationId. 비밀 1:1 · peer 축 재배선.
 */
export function defaultKAuthorLookup(
  authorId: AuthorId,
  conversationId: ConversationId,
): Uint8Array | null {
  return useKAuthorSessionStore.getState().peek(authorId, conversationId)?.bytes ?? null;
}

/**
 * DAO 부트스트랩 · 성공한 backend (SQLCipher 활성 or in-memory fallback) 을 ·
 * store 에 · 주입. idempotent · 마지막 호출이 · 이긴다.
 *
 * `preferInMemory`: 강제로 · in-memory 사용 (테스트 · SQLCipher 비활성 진단용).
 */
export function bindSecretSignalMessageDao(options: {
  selfUserId: AuthorId;
  lookupKAuthor?: KAuthorLookup;
  preferInMemory?: boolean;
}): Promise<SecretSignalMessageDao> {
  return serializeSecretMessageStoreLifecycle(async () => {
    const existing = useSecretSignalMessageStore.getState().dao;
    if (existing !== null) return existing as SecretSignalMessageDao;

    const lookup = options.lookupKAuthor ?? defaultKAuthorLookup;
    let dao: SecretSignalMessageDao | null = null;
    if (options.preferInMemory !== true) {
      dao = await sqliteSecretSignalMessageDaoIfEncrypted({
        selfUserId: options.selfUserId,
        lookupKAuthor: lookup,
      });
    }
    if (dao === null) {
      if (options.preferInMemory !== true) {
        console.warn(
          '[secret-signal-message-db] SQLCipher backend unavailable · binding in-memory fallback',
        );
      }
      dao = new InMemorySecretSignalMessageDao({
        selfUserId: options.selfUserId,
        lookupKAuthor: lookup,
      });
      await dao.open();
    }
    useSecretSignalMessageStore.getState().bind(dao);
    return dao;
  });
}

/**
 * Logout wipe: rows 를 · 먼저 · 비우고 · encrypted DB 파일 자체를 · 지운다.
 * 로그아웃 시 · master 가 · 지워지면 · 다음 세션에서 · 새 파일로 · fresh 하지만
 * · 잔존 파일 · shared-device 노출 최소화를 위해 · 여기서 · 명시적으로 · 삭제.
 * best-effort — DAO wipe 실패해도 · 파일 삭제까지는 · 반드시 · 도달.
 */
export function purgeSecretSignalPersistence(
  options: {
    /**
     * 방 목록(`secret-peer-conversations`)을 남긴다 — **모듈 초기화 전용.**
     *
     * 로그아웃과 초기화는 위협 모델이 다르다. 로그아웃은 "다음 계정에게 이전 계정의
     * 대화 상대가 보이면 안 된다" 라서 지워야 하지만, 초기화는 **같은 사용자**가 자기
     * 모듈을 새로 등록하는 것뿐이다. 여기서 방 목록까지 지우면 재등록 후 기존 비밀
     * 채팅방이 통째로 사라져, 사용자는 대화가 없어진 것으로 본다.
     *
     * 방 목록은 SecureStore 에 있어 K_seal 회전과 무관하게 살아남는다 — 지우지만
     * 않으면 그대로 남는다. 메시지 본문은 암호화 DB 안이라 어차피 사라진다.
     */
    keepConversations?: boolean;
  } = {},
): Promise<void> {
  return serializeSecretMessageStoreLifecycle(async () => {
    if (options.keepConversations !== true) {
      // 방장 각자 생성 방 기록 (task #14) 도 함께 wipe — 남기면 같은 기기의 다음
      // 계정 세션에서 이전 계정의 비밀 대화 상대 목록이 빈 행으로 노출된다.
      try {
        useSecretPeerConversationsStore.getState().clearAll();
      } catch {
        // best-effort — 아래 rows/파일 wipe 는 계속 진행한다.
      }
    }
    const dao = useSecretSignalMessageStore.getState().dao;
    if (dao !== null) {
      await useSecretSignalMessageStore
        .getState()
        .deleteAllForLogout()
        .catch(() => {
          // best-effort
        });
      await dao.close().catch(() => {
        // best-effort
      });
      useSecretSignalMessageStore.setState({ dao: null });
    }
    await deleteSecretSignalMessageDatabase();
  });
}
