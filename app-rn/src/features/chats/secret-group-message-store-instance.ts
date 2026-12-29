/**
 * App-wide `SecretGroupMessageStore` singleton.
 *
 * 비밀 그룹용 · 로컬 메시지 zustand · singleton. 정상 그룹 (`useNormalGroupStore`)
 * 와 · 파일 · 키 · Map 이 · 완전 분리되어 · 두 종류의 히스토리가 · 서로에게 · 노출
 * 되지 않는다.
 *
 * ## Zustand · 팩토리 재사용
 *
 * `createNormalGroupStore()` 와 · 같은 shape 을 · 그대로 · 재사용. 차이는 · DAO
 * backend · 하나뿐 · store 내부 로직 (append · load · update · summary refresh)
 * 은 · 정상 그룹과 · 완전 동일. 이 방식으로 · use-normal-group 안의 · store 스왑
 * 라우팅 (`deps.secretGroup?.messageStore ?? useNormalGroupStore`) 이 · 자연스럽게
 * · 성립한다.
 *
 * ## DAO 부트스트랩
 *
 * 새 epoch 행은 전역 그룹 epoch 런타임을 통해 K_msg로 재봉인한다. 기존 행을 읽을
 * 수 있도록 과거 K_author lookup은 호환 경로로만 남긴다.
 *
 * ## WS 라우팅 (subscription 층)
 *
 * `normal-group-subscription.ts`는 `sg_` 방을 이 store로 라우팅한다. 수신 평문은
 * append가 끝나기 전에 K_msg로 다시 봉인되며 정상 그룹 DB에는 기록하지 않는다.
 *
 * ## 로그아웃 · `purgeSecretGroupPersistence`
 *
 * 로그아웃 시 · rows wipe 만 · 수행 (파일 삭제는 · 비밀 1:1 · `purgeSecretSignal
 * Persistence` 가 · 담당 · 두 DAO 가 · 같은 파일 · 공유 · 파일 삭제는 · 한 쪽만
 * · 하면 · 자연 · 두 세트 · rows · 사라짐). 이 함수는 · dao.close 만 수행 · store
 * · dao 참조 해제. 재로그인 시 · bindSecretGroupMessageDao 로 · 다시 · open.
 */

import {
  useGroupKAuthorSessionStore,
  type GroupId,
} from '@/features/module/option-b/group-kauthor-session-store';
import type { AuthorId } from '@/features/module/option-b/types';

import { ROOM_PAGE_SIZE } from './message-page';
import { createNormalGroupStore } from './normal-group-store';
import type { NormalGroupStoreState } from './normal-group-store';
import { serializeSecretMessageStoreLifecycle } from './secret-message-store-lifecycle';
import {
  InMemorySecretGroupMessageDao,
  sqliteSecretGroupMessageDaoIfEncrypted,
  type GroupKAuthorLookup,
  type GroupEpochLocalCrypto,
  type SecretGroupMessageDao,
} from './secret-group-message-db';
import { getGroupEpochChat } from './epoch/use-epoch-conversation';

/**
 * 앱 전역 · zustand 인스턴스. `useSecretGroupMessageStore.getState()` 로 · 접근.
 * 쪽 단위로 읽는다 — 행마다 K_author 로 풀어야 해서 방 전체를 읽으면 쌓인 방이 느려진다
 * (`message-page`).
 */
export const useSecretGroupMessageStore = createNormalGroupStore({
  pageSize: ROOM_PAGE_SIZE,
});

export type SecretGroupMessageStoreState = NormalGroupStoreState;

/**
 * 기본 K_author lookup · 프로덕션 · 이 함수 · 사용. 테스트는 · caller 가 · 직접
 * `bindSecretGroupMessageDao({ lookupKAuthor: customLookup, ... })` 로 · override.
 */
export function defaultGroupKAuthorLookup(groupId: GroupId, authorId: AuthorId): Uint8Array | null {
  return useGroupKAuthorSessionStore.getState().peek(groupId, authorId)?.bytes ?? null;
}

/**
 * DAO 부트스트랩 · 성공한 backend (SQLCipher 활성 or in-memory fallback) 을 ·
 * store 에 주입. bind/purge를 직렬화하고 이미 열린 DAO는 재사용한다.
 */
export function bindSecretGroupMessageDao(options: {
  selfUserId: AuthorId;
  lookupKAuthor?: GroupKAuthorLookup;
  preferInMemory?: boolean;
}): Promise<SecretGroupMessageDao> {
  return serializeSecretMessageStoreLifecycle(async () => {
    const existing = useSecretGroupMessageStore.getState().dao;
    if (existing !== null) return existing as SecretGroupMessageDao;

    const lookup = options.lookupKAuthor ?? defaultGroupKAuthorLookup;
    // Resolve the active epoch runtime per operation, including after a module reconnect.
    const epochCrypto: GroupEpochLocalCrypto = {
      sealLocal: (header, body) => {
        const epoch = getGroupEpochChat();
        if (epoch === null) throw new Error('group_epoch_module_not_ready');
        return epoch.sealLocal(header, body);
      },
      openLocal: (header, record) => {
        const epoch = getGroupEpochChat();
        if (epoch === null) throw new Error('group_epoch_module_not_ready');
        return epoch.openLocal(header, record);
      },
    };
    let dao: SecretGroupMessageDao | null = null;
    if (options.preferInMemory !== true) {
      dao = await sqliteSecretGroupMessageDaoIfEncrypted({
        selfUserId: options.selfUserId,
        lookupKAuthor: lookup,
        epochCrypto,
      });
    }
    if (dao === null) {
      dao = new InMemorySecretGroupMessageDao({
        selfUserId: options.selfUserId,
        lookupKAuthor: lookup,
        epochCrypto,
      });
      await dao.open();
    }
    useSecretGroupMessageStore.getState().bind(dao);
    return dao;
  });
}

/**
 * Logout wipe · rows 는 · 비우고 · dao close. 파일 삭제는 · 하지 않는다 · 비밀
 * 1:1 · `purgeSecretSignalPersistence` 가 · 같은 파일을 · 지우면 · 이 DAO 의
 * · 테이블 rows 도 · 함께 · 사라짐 (물리 공유 파일). 재로그인 시 ·
 * `bindSecretGroupMessageDao` 가 · 새 파일에 · CREATE IF NOT EXISTS 로 · 재생성.
 */
export function purgeSecretGroupPersistence(): Promise<void> {
  return serializeSecretMessageStoreLifecycle(async () => {
    const dao = useSecretGroupMessageStore.getState().dao;
    if (dao === null) return;
    await useSecretGroupMessageStore
      .getState()
      .deleteAllForLogout()
      .catch(() => {
        // best-effort
      });
    await dao.close().catch(() => {
      // best-effort
    });
    useSecretGroupMessageStore.setState({ dao: null });
  });
}
