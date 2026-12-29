/**
 * Option B · 모듈 초기화 — 모듈 명령(`0x73`)과 **폰 쪽 정리**를 한 묶음으로.
 *
 * ## 왜 클라이언트가 아니라 여기서 하나
 *
 * `resetModule()` 은 모듈 안을 비운다 (K_seal 회전 · 대화 키 삭제 · 주인 기록 삭제).
 * 그런데 폰에는 그 모듈을 신뢰하는 앵커, 옛 K_seal 로 봉인된 비밀 DB, RAM 의
 * K_author 사본, 초기화 코드 사본이 남는다. 이걸 안 지우면
 *   - 기기 등록 화면이 앵커를 보고 "이미 등록됨" 으로 오판하고
 *   - 재등록 뒤 bootstrap 이 **열린 vault 를 그대로 재사용**해(`open()` 은 idempotent)
 *     새 K_seal 로 다시 열지 않으며
 *   - 옛 대화 키가 RAM 에 남는다.
 * 클라이언트가 채팅 저장소를 import 하면 의존 방향이 뒤집히므로(저장소 → 클라이언트
 * 타입) 이 파일이 둘을 잇는다. 화면은 `resetModule()` 대신 {@link resetModuleAndCleanup}
 * 을 부른다.
 *
 * ## 로그아웃 정리(`runSignOutCleanup`)를 부르지 않는 이유 (2026-09-09 Codex)
 *
 * 그쪽은 device 키 · 계정 세션 · 일반채팅 DB · 클라이언트 캐시(`resetSecretModuleClient`
 * → `disconnect()`)까지 지운다. 폰 분실 흐름은 **같은 BLE 세션에서 곧바로 재등록**해야
 * 하는데, 클라이언트를 끊으면 `sessionModuleIdentityPub` 과 보류 앵커(`pendingAnchor`)가
 * 사라져 재등록이 불가능해진다. 여기서는 세션과 클라이언트 객체를 건드리지 않는다.
 *
 * ## 순서
 *
 * 1. vault close — K_seal 이 바뀌었으니 열린 SQLCipher 핸들부터 닫는다
 *    (`binu-secret-sessions.db` · `binu-secret-prekeys.db`)
 * 2. K_author RAM 캐시 flush (1:1 · 그룹) · 봉인 대기 큐 비움 — 모듈의 K_author 가
 *    지워졌으니 이 사본과 큐의 프레임은 더 이상 쓸 곳이 없다
 * 3. 비밀 DB purge (그룹 → 1:1 → legacy) — 옛 K_seal 로 봉인된 파일
 * 4. 신뢰 앵커 · 코드 사본 삭제
 *
 * 각 단계는 best-effort — 하나가 실패해도 다음을 계속한다. 모듈은 이미 초기화됐으므로
 * 여기서 멈추면 폰만 반쯤 옛 상태로 남는다.
 *
 * ⚠️ 호출 시점: `resetModule()` **직후 · `enrollOwner()` 이전**. 재등록 뒤에 부르면
 * 새로 박은 앵커를 지운다. 폰 분실 흐름(새 폰)에서는 지울 것이 없어 거의 no-op 다.
 */

import * as SQLite from 'expo-sqlite';

import { lockEpochSessions } from '@/features/chats/epoch/epoch-lifecycle';
import { isEpochRoomId } from '@/features/chats/epoch/epoch-room-id';
import { useSecretPeerConversationsStore } from '@/features/chats/secret-peer-conversations-store';
import {
  bindSecretGroupMessageDao,
  purgeSecretGroupPersistence,
} from '@/features/chats/secret-group-message-store-instance';
import { deleteSecretDatabase } from '@/features/chats/secret-message-db';
import {
  bindSecretSignalMessageDao,
  purgeSecretSignalPersistence,
} from '@/features/chats/secret-signal-message-store-instance';
import { clearUnknownSenderPending } from '@/features/chats/unknown-sender-pending-store';
import { useAuthStore } from '@/store/auth-store';

import { getCtDoublePendingStore } from './ct-double-pending-store';
import { markEpochPrekeyResetPending } from './epoch-prekey-reset-pending';
import { useGroupKAuthorSessionStore } from './group-kauthor-session-store';
import { useKAuthorSessionStore } from './k-author-session-store';
import { clearStoredFingerprint } from './module-fingerprint-store';
import { clearStoredTrustedIdentityPub } from './module-identity-pub-store';
import { backfillModuleRegistrationFromAnchor } from './module-registration-history';
import { clearStoredSerialHint } from './module-serial-hint-store';
import { clearUploadedModuleIdentityCache } from './module-identity-registration';
import { clearStoredKnownDevice } from './module-known-device-store';
import { clearStoredResetCode } from './reset-code-store';
import type { SecretModuleClient } from './secret-module-client';
import { useSecretVaultStore } from './secret-vault-store';

async function safe(label: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
  } catch (err) {
    // best-effort · 다음 단계를 막지 않는다.
    console.warn(`[module-reset] ${label} · FAILED`, err);
  }
}

/**
 * 모듈 초기화 성공 직후의 폰 쪽 정리. 세션 · 클라이언트 객체는 건드리지 않는다.
 *
 * 순서와 이유는 파일 상단 참조.
 */
export async function runModuleResetLocalCleanup(): Promise<void> {
  console.warn('[module-reset] 🧹 폰 쪽 정리 · vault · K_author 캐시 · 비밀 DB · 앵커 · 코드 사본');
  lockEpochSessions();
  await safe('markEpochPrekeyResetPending', () =>
    markEpochPrekeyResetPending(useAuthStore.getState().username),
  );

  // 1. vault 닫기 — K_seal 회전 뒤 idempotent open 이 옛 스토어를 돌려주지 않게.
  const epochDatabaseName = useSecretVaultStore.getState().epochDatabase?.storageName;
  await safe('SecretVaultStore.close', () => useSecretVaultStore.getState().close());
  if (epochDatabaseName && /^binu-secret-epoch-v1(?:-[0-9a-f]{32})?\.db$/.test(epochDatabaseName)) {
    await safe('deleteScopedEpochMessageDatabase', () =>
      SQLite.deleteDatabaseAsync(epochDatabaseName),
    );
  }
  await safe('deleteEpochMessageDatabase', () =>
    SQLite.deleteDatabaseAsync('binu-secret-epoch-v1.db'),
  );
  // A reset destroys independent room roots. These room IDs cannot be reused.
  // Keep account/module metadata and deletion tombstones; only remove list entries.
  await safe('removeEpochConversationRecords', async () => {
    await useSecretPeerConversationsStore.getState().hydrate();
    const records = useSecretPeerConversationsStore.getState();
    for (const roomId of Object.keys(records.records)) {
      if (isEpochRoomId(roomId)) await records.removeDurably(roomId);
    }
  });

  // 2. RAM 의 대화 키 사본 · 봉인 대기 큐.
  await safe('KAuthorSessionStore.flushAll', () => {
    useKAuthorSessionStore.getState().flushAll();
  });
  await safe('GroupKAuthorSessionStore.flushAll', () => {
    useGroupKAuthorSessionStore.getState().flushAll();
  });
  await safe('CtDoublePendingStore.clear', () => {
    getCtDoublePendingStore().clear();
  });
  await safe('UnknownSenderPending.clear', () => {
    clearUnknownSenderPending();
  });

  // 3. 옛 K_seal 로 봉인된 비밀 DB. 그룹 DAO 가 같은 파일을 공유하므로 그룹 close 를
  //    먼저 한 뒤 1:1 purge 가 파일 삭제까지 담당한다 (sign-out-cleanup 과 같은 순서).
  await safe('purgeSecretGroupPersistence', () => purgeSecretGroupPersistence());
  // 기존 방식의 방 목록은 남긴다. Epoch 방은 위에서 제거했다.
  // 초기화는 **같은 사용자**가 자기 모듈을 새로 등록하는 것이라,
  // 로그아웃처럼 대화 상대를 감출 이유가 없다. 지우면 재등록 후 기존 비밀 채팅방이
  // 통째로 사라져 사용자는 대화가 없어진 것으로 본다. 메시지 본문은 옛 K_seal 로
  // 봉인돼 있어 어차피 못 읽지만, **방과 상대는 그대로 남아 대화를 이어갈 수 있다.**
  await safe('purgeSecretSignalPersistence', () =>
    purgeSecretSignalPersistence({ keepConversations: true }),
  );
  await safe('deleteSecretDatabase (legacy)', () => deleteSecretDatabase());

  // 4. 이 모듈을 신뢰하던 앵커 · 코드 사본. 앵커가 남으면 등록 화면이 "이미 등록됨"
  //    으로 오판하고, 재등록 때 pendingAnchor 커밋이 새 값으로 덮어쓰기는 하지만
  //    그 사이 상태가 거짓이다.
  // 이 기능 전부터 쓰던 사람도 초기화 뒤 '모듈 없으면 가리기' 스위치를 계속 쓰게, 앵커를 지우기 전에
  // 등록 이력부터 남긴다(2026-11-12).
  await safe('backfillModuleRegistrationFromAnchor', () => backfillModuleRegistrationFromAnchor());
  await safe('clearStoredTrustedIdentityPub', () => clearStoredTrustedIdentityPub());
  await safe('clearStoredFingerprint', () => clearStoredFingerprint());
  await safe('clearStoredSerialHint', () => clearStoredSerialHint());
  await safe('clearStoredKnownDevice', () => clearStoredKnownDevice());
  await safe('clearStoredResetCode', () => clearStoredResetCode());
  // 일반 채팅 모듈 보호(2026-11-03) — 모듈 신원을 올린 기록이 보호를 켜는 근거라, 초기화하면 지운다.
  // 안 지우면 다시 등록하지 않은 사람의 일반 채팅이 받는 쪽에서 계속 가려졌다. 다시 등록하면
  // 부트스트랩(`ensureModuleIdentityRegistered`)이 다시 적는다.
  await safe('clearUploadedModuleIdentityCache', () => clearUploadedModuleIdentityCache());

  // 5. **비밀채팅 DB 를 다시 연다.**
  //
  // 위 purge 는 옛 K_seal 로 봉인된 파일을 지우면서 스토어의 DAO 참조를 null 로
  // 떨군다. 그런데 그걸 다시 묶는 곳은 `_layout.tsx` 의 effect 하나뿐이고 그 effect 는
  // **아이디가 바뀔 때만** 돈다. 모듈 초기화는 아이디를 바꾸지 않으므로 영영 안 돈다 —
  // 그 결과 재등록을 마치고 모듈이 정상으로 붙어도 메시지를 보낼 때마다 "전송 실패" 가
  // 뜬다. 앱을 껐다 켜야만 풀렸다.
  //
  // 여기서 바로 열 수 있는 이유는 이 DB 의 열쇠가 **K_seal 이 아니라 폰의 마스터
  // 키**에서 나오기 때문이다(`getSecretSignalMessageDbKey`). 모듈 초기화는 마스터를
  // 건드리지 않으므로 열쇠는 그대로 있고, 파일만 새로 만들어진다.
  //
  // 로그인 전(아이디 없음)이면 열지 않는다 — 그때는 `_layout` 의 effect 가 로그인
  // 시점에 제대로 묶어 준다.
  const selfUserId = useAuthStore.getState().username;
  if (selfUserId.length > 0) {
    await safe('bindSecretSignalMessageDao', async () => {
      await bindSecretSignalMessageDao({ selfUserId });
    });
    await safe('bindSecretGroupMessageDao', async () => {
      await bindSecretGroupMessageDao({ selfUserId });
    });
  }

  console.warn('[module-reset] ✅ 폰 쪽 정리 완료');
}

/**
 * 모듈 초기화 — `0x73` 전송 + 성공 시 폰 쪽 정리.
 *
 * 실패(`reset_rejected` · `reset_locked` 등)면 아무것도 지우지 않고 그대로 던진다 —
 * 모듈이 여전히 바인딩돼 있으므로 폰 상태도 그대로여야 한다.
 *
 * 성공 후 연결은 유지되고 `client.peerState()` 는 `unbound` 다. 폰 분실 흐름은 이어서
 * `client.enrollOwner()` 를 부르고, 설정의 초기화 화면(기존 폰)은 `0x73` OK 직후 연결을 끊고,
 * 화면을 떠날 때 bootstrap 에 돌려준다.
 *
 * ## 응답을 못 받은 경우는 여기서 못 고친다
 *
 * `0x73` 은 대화 키를 슬롯 상한까지 전수 순회하며 지우고(천 건이 넘는 플래시 삭제다),
 * 모듈은 그 일을 **다 끝낸 뒤에야** OK 를 만든다. 그래서 어긋남은 한 방향으로만 생긴다 —
 * **모듈은 지웠는데 앱이 먼저 포기하는** 쪽이다. 그 상태가 최악이다: 모듈은 주인이
 * 없는데 폰에는 앵커와 옛 vault 가 남아, 다시 초기화를 눌러도 `NOT_BOUND` 로 거절당한다.
 *
 * 그렇다고 **여기서** 모듈에 다시 물어볼 수는 없다. 타임아웃이 나는 그 순간 클라이언트가
 * 세션 AEAD 를 폐기하고 링크도 놓는데(`real-secret-module-client` 의 timeout 처리 ·
 * `dropLinkAfterSessionLoss` · reason `session_lost`), `0x72` 도 그 세션을 써야 하므로 곧바로
 * `not_connected` 로 죽는다. 재협상은 다음 `connect()` 안에서만 일어난다.
 * 즉 이 자리에서의 화해는 **성공할 수 없는 코드**다.
 *
 * 대신 **다음에 등록 화면으로 들어올 때** 화해한다 — 그때는 상호인증을 막 끝내 세션이
 * 살아 있고, 모듈 identity 를 앵커와 대조할 수 있어 옆 모듈을 내 것으로 오인할 위험도
 * 없다. 앱이 죽거나 배터리가 나간 경우까지 같은 경로로 덮인다.
 * (`device-registration-screen.tsx` 의 `judged === unbound` + 앵커 일치 분기)
 */
export async function resetModuleAndCleanup(
  client: SecretModuleClient,
  resetCode: string,
): Promise<void> {
  await client.resetModule(resetCode);
  await runModuleResetLocalCleanup();
}
