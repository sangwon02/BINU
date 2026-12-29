/**
 * 로그아웃 · 계정 전환 정리.
 *
 * ## 두 가지 정리 (2026-10-20)
 *
 * - **로그아웃 (`runSignOutCleanup`)** — 대화 · 키 · 모듈 연결 기록은 **남긴다.** 같은
 *   계정으로 다시 로그인하면 그대로 이어서 쓴다. 지우는 것은 지금 이 순간 열려 있는 것뿐이다:
 *   소켓(서버 push 차단) · RAM 의 K_author · 복호된 미디어 · 대기열 · 비밀 저장소 핸들 ·
 *   모듈 연결 · 서버 응답 캐시. 다음 로그인에서 서버에 identity · prekey 를 다시 올리게
 *   표시해 둔다 — 그 사이 같은 계정이 다른 기기에서 로그인해 서버 identity 가 바뀌었을 수
 *   있다(단일 세션 정책).
 * - **로컬 데이터 전체 삭제 (`runLocalDataWipe`)** — 이 기기의 데이터를 이전 계정 몫까지
 *   전부 지운다. **다른 계정이 로그인할 때**(`auth.ts` 의 `wipeLocalDataIfAccountChanged`)와
 *   **서버에 계정이 없을 때** 돈다. 아래 "왜 필요" 가 그 이유다.
 *
 * 예전에는 로그아웃할 때마다 전체 삭제를 돌려서, 같은 계정으로 다시 로그인해도 대화가
 * 전부 사라졌다.
 *
 * ## 왜 필요 (전체 삭제)
 *
 * 다른 계정이 이 기기로 로그인할 때 이전 계정의 자산이 남으면:
 *   - 이전 · 유저의 · Signal identity · Keystore · 잔존 → 새 유저가 · 이전 서명키로 · 활동 · 위조
 *   - K_author RAM cache · 잔존 → 잘못된 · 방 컨텍스트로 · 이전 유저 · 메시지 · 자체 · 복호
 *   - K_seal vault · 열려있음 → 이전 유저 · 비밀 DB · 그대로 · 접근 가능
 *   - WS 소켓 · 열려있음 → 이전 · Bearer 로 · 서버가 · 이전 유저 · 이벤트 · 계속 · push
 *   - TOFU · pairing_fingerprint · 유지 · 다른 모듈로 · 갈아끼워도 · 옛 검증
 *
 * ## 정리 순서 (역-의존성 · 전체 삭제)
 *
 *  1. **WS 소켓 close** · 서버가 · 이후 · push · 못 하게 · 먼저 · 차단
 *  2. **K_author RAM cache flushAll** · 32B zeroize · 최우선 · 크립토 자산
 *  3. **Secret vault close** · SessionStore + PrekeyStore · SQLCipher handle · 종료
 *  4. **Crypto store reset** · identity provider clear + session store close + prekey close
 *     + rotation timer stop + master key SecureStore wipe
 *  5. **SQLCipher DB 파일 삭제**
 *  6. **Module SecureStore wipe** · pairing_fingerprint · identity_pub trusted · uploaded marker
 *     · secret DB key slot · module binding · connection log · SPK/prekey 파일 · 등
 *  7. **Zustand 인메모리 · reset** · module store · secret module · 등 · client 참조 · 초기화
 *  8. **TanStack Query cache clear** · 서버 응답 캐시 · fresh
 *
 * ## Best-effort
 *
 * 각 단계 · try/catch · 실패해도 · 다음 단계 · 진행. 최악의 · 부분 실패 · 다음 · 부팅 시 · self-heal ·
 * 로 · 복구 가능.
 */

import { clearPokeVault } from '@/features/poke/poke-key-vault';
import { usePokeStore } from '@/features/poke/poke-store';

import { lockEpochSessions } from '@/features/chats/epoch/epoch-lifecycle';
import { deleteAllEpochDatabases } from '@/features/chats/epoch/epoch-message-store';
import { clearPendingGroupEpoch } from '@/features/chats/epoch/group-epoch-pending';
import { queryClient } from '@/lib/query-client';

// Sockets
import { kauthorRelaySocket } from '@/api/ws/kauthor-relay-socket';
import { normalMessageSocket } from '@/api/ws/normal-message-socket';
import { chatSocket } from '@/api/ws/socket-client';

// RAM · Zustand stores
import {
  clearCtDoubleReplayHandlers,
  getCtDoublePendingStore,
} from '@/features/module/option-b/ct-double-pending-store';
import { useGroupKAuthorSessionStore } from '@/features/module/option-b/group-kauthor-session-store';
import { useKAuthorSessionStore } from '@/features/module/option-b/k-author-session-store';
import { usePeerModulePresenceStore } from '@/features/module/option-b/peer-module-presence';
import { useSecretVaultStore } from '@/features/module/option-b/secret-vault-store';
import { resetSecretModuleClient } from '@/features/module/option-b/secret-module-provider';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import { useSelfSecretGroupsStore } from '@/features/module/option-b/self-secret-groups-store';
import { clearAuthorAliveRecords } from '@/features/module/option-b/author-alive-tracker';
import { resetStaleKAuthorRetryState } from '@/features/chats/normal-message-ws';
import { cancelAllTtl } from '@/features/chats/ttl-schedule';
import { useCopresenceStore } from '@/features/chats/copresence-lock-store';
import { resetRoomPresence } from '@/features/module/option-b/room-presence-gate';
import { clearModuleIdentityCache } from '@/features/module/option-b/module-identity-api';
import { resetStaleGroupKAuthorRetryState } from '@/features/chats/normal-group-ws';
import { useSecretMediaCache } from '@/features/media/secret-media-cache';
import { useNormalMediaCache } from '@/features/media/normal-media-cache';
import { purgeMediaCacheForSignOut } from '@/features/media/large-media-transfer';
import { clearRecentChatSearches } from '@/features/chats/recent-chat-searches';
import { clearAllCharacterData } from '@/features/pixel-character/character-photo-files';
import { useFriendGroupsStore } from '@/features/friends/friend-groups-store';
import { clearRecentSearches } from '@/features/friends/recent-searches';
import { useUserAvatarStore } from '@/features/friends/user-avatar-store';
import { resetContactAutoAdd } from '@/features/friends/contact-sync';
import { clearAllBlockedUsers, useBlockedUsersStore } from '@/features/friends/blocked-users-store';
import {
  clearAllNewFollowerSeen,
  useNewFollowerSeenStore,
} from '@/features/friends/new-follower-seen';
import { usePinnedConversationsStore } from '@/features/chats/pinned-conversations-store';
import { clearAllRoomLocks } from '@/features/chats/room-lock-store';
import { clearPcOutbox } from '@/features/linked-devices/phone-device-outbox';
import { useReadReceiptStore } from '@/features/chats/read-receipt-store';
import { useChatDraftStore } from '@/features/chats/chat-draft-store';
import { useModuleGateNoticeStore } from '@/features/chats/module-gate-notice';
import { clearModuleGateOutbox } from '@/features/chats/module-gate-outbox';
import { usePeerModuleGateStore } from '@/features/chats/module-gate-peer';
import { useModuleGateRoomStore } from '@/features/chats/module-gate-room-store';
import { useTapToRevealStore } from '@/features/chats/tap-to-reveal-store';
import { useNotificationMuteStore } from '@/features/notifications/notification-mute-store';
import { clearAppIconBadge } from '@/features/notifications/app-icon-badge';
import { clearHomeWidget } from '@/features/widget/home-widget';
import { useScheduleStore } from '@/features/schedule/schedule-store';
import { clearShareIntake, resetShareIntakeMemory } from '@/features/share/share-intake-store';
import { assistantService } from '@/features/assistant/assistant-service';
import { useAssistantSettingsStore } from '@/features/assistant/assistant-settings-store';
import { clearAllPolicyData, usePolicyStore } from '@/features/policy/policy-store';
import { resetPolicyRuntime } from '@/features/policy/check/policy-session-store';
import { useModuleConnectionLog } from '@/features/module/module-connection-log';
import { useModuleStore } from '@/store/module-store';
import { MODULE_STATUS } from '@/features/module/types';
import { useSecretPlaintextCache } from '@/features/media/secret-plaintext-cache';
import { useMediaProgressStore } from '@/features/media/media-progress-store';
import { useCryptoStore } from '@/store/crypto-store';
import { clearIdentityCheckMarker } from '@/features/crypto/identity-takeover-check';
import { useUnreadStore } from '@/features/notifications/unread-store';
import { clearAllOwnNotices, useSystemNoticeStore } from '@/features/chats/system-notice-store';

// SQLCipher · 물리 wipe
import { purgeNormalSignalPersistence } from '@/features/chats/normal-signal-message-store-instance';
import {
  purgeNormalGroupPersistence,
  useNormalGroupStore,
} from '@/features/chats/normal-group-store-instance';
import {
  deleteAllGroupKeys,
  rememberedGroupKeyIds,
  rememberGroupKeyIds,
} from '@/features/chats/group-master-key-store';
import { clearSkdmDeliveryRecords } from '@/features/chats/skdm-delivery-tracker';
import { conversationsQueryKey } from '@/api/hooks/useConversations';
import type { ConversationSummary } from '@/api/schemas/conversations';
import { purgeMessageReactionsPersistence } from '@/features/chats/message-reactions-store-instance';
import { purgeSecretSignalPersistence } from '@/features/chats/secret-signal-message-store-instance';
import { purgeSecretGroupPersistence } from '@/features/chats/secret-group-message-store-instance';
import { deleteSecretDatabase } from '@/features/chats/secret-message-db';
import { purgeSecretPersistence } from '@/features/chats/secret-message-store-instance';
import { clearUnknownSenderPending } from '@/features/chats/unknown-sender-pending-store';

// Module · SecureStore wipe
import { clearStoredTrustedIdentityPub } from '@/features/module/option-b/module-identity-pub-store';
import { clearModuleRegistrationHistory } from '@/features/module/option-b/module-registration-history';
import { clearStoredFingerprint } from '@/features/module/option-b/module-fingerprint-store';
import { clearStoredSerialHint } from '@/features/module/option-b/module-serial-hint-store';
import { clearStoredKnownDevice } from '@/features/module/option-b/module-known-device-store';
import { clearStoredResetCode } from '@/features/module/option-b/reset-code-store';
import { clearUploadedModuleIdentityCache } from '@/features/module/option-b/module-identity-registration';
import { clearModuleBinding } from '@/features/module/ble/module-binding';
import { clearDeviceRegisteredMarker } from '@/features/module/device-register-one-shot';

/** 지금 메모리에 있는 그룹 id — 서버 대화 목록 캐시 + 로컬 그룹 요약. */
function knownGroupIdsForWipe(): string[] {
  const ids = new Set<string>();
  const summaries = queryClient.getQueryData<ConversationSummary[]>(conversationsQueryKey());
  for (const summary of summaries ?? []) {
    const id = summary.conversation_id;
    if (id.startsWith('g_') || id.startsWith('sg_')) ids.add(id);
  }
  for (const group of useNormalGroupStore.getState().groupSummaries) ids.add(group.groupId);
  return [...ids];
}

async function safe(label: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
  } catch (err) {
    // best-effort · 로그아웃 · 진행 · 막지 않음.
    console.warn(`[sign-out-cleanup] ${label} · FAILED`, err);
  }
}

/**
 * 정리는 한 번에 하나씩 돈다 — 진행 중인 같은 종류가 있으면 그 promise 에 합류한다.
 *
 * 로그아웃은 **한 번에 여러 곳에서 발화한다.** 단일 세션 정책으로 튕길 때 WS 프레임
 * 한 발과, 그 순간 날아가고 있던 REST 요청 N 개의 401 이 거의 동시에 도착한다. 가드가
 * 없으면 정리가 N+1 번 겹쳐 돌면서 같은 DB 핸들을 두 번 닫고 같은 파일을 두 번
 * 지우려 든다(예전에 "11초간 cleanup 4회" 로 실제 겪은 모양이다). 로그아웃 직후 다른
 * 계정이 로그인하면 전체 삭제는 로그아웃 정리가 끝난 뒤에 돈다.
 */
let inFlightSignOut: Promise<void> | null = null;
let inFlightWipe: Promise<void> | null = null;
let cleanupTail: Promise<void> = Promise.resolve();

function serialize(run: () => Promise<void>): Promise<void> {
  const next = cleanupTail.then(run, run);
  cleanupTail = next.catch(() => undefined);
  return next;
}

/**
 * 로그아웃 — 대화 · 키 · 모듈 연결 기록은 남긴다 (파일 머리말 "두 가지 정리").
 *
 * 호출자 · `auth.ts` · `signOut()` · 액션 · session storage clear 하기 · 전에 · 실행.
 */
export async function runSignOutCleanup(): Promise<void> {
  lockEpochSessions();
  if (inFlightSignOut !== null) {
    console.warn('[sign-out-cleanup] 이미 진행 중 · 합류');
    return inFlightSignOut;
  }
  inFlightSignOut = serialize(runSignOutCleanupOnce).finally(() => {
    inFlightSignOut = null;
  });
  return inFlightSignOut;
}

export interface LocalDataWipeOptions {
  /**
   * 공유 받아 둔 사진을 남긴다 — 로그인 직전의 정리에서만 쓴다. 이전 계정의 사진은 로그아웃 때 이미
   * 지워졌으니 이때 남아 있는 것은 **로그아웃 상태에서 방금 공유한 사진**이다. 새로 설치한 앱에서
   * 공유부터 하고 첫 로그인을 하면 이 사진이 지워져 피커가 뜨지 않았다.
   */
  keepPendingShares?: boolean;
}

/**
 * 이 기기의 로컬 데이터 전체 삭제 — 다른 계정 로그인 · 서버에 계정 없음.
 * 완료 시점 · 다음 · 로그인 · 부팅 시점의 · fresh · 상태 · 보장.
 */
export async function runLocalDataWipe(options: LocalDataWipeOptions = {}): Promise<void> {
  lockEpochSessions();
  if (inFlightWipe !== null) {
    console.warn('[sign-out-cleanup] 전체 삭제 이미 진행 중 · 합류');
    return inFlightWipe;
  }
  inFlightWipe = serialize(() => runLocalDataWipeOnce(options)).finally(() => {
    inFlightWipe = null;
  });
  return inFlightWipe;
}

/**
 * 다른 계정으로 로그인할 때만 추가로 지우는 것. 같은 계정이 다시 로그인할 때는 남겨야 해서
 * 일반 로그아웃(`runSignOutCleanup`)에는 넣지 않는다. `auth.ts` 가 `runSignOutCleanup`
 * 다음에 부른다.
 */
export async function runAccountSwitchCleanup(): Promise<void> {
  // 그룹 마스터키 · 방장 서명키. 남기면 새 계정이 이전 계정이 만든 그룹의 멤버일 때 폭파
  // 버튼이 뜨고(`canBlastGroup` 은 서명키가 있으면 true) 이전 계정의 키로 서명한 폭파를
  // 서버가 받아들인다. 로그아웃 정리가 2.9 에서 그룹 id 를 인덱스에 적어 둔다.
  // 그룹별 "내 키를 받은 사람" 기록 — 이전 계정의 단톡 id · 멤버 이름이 남지 않게. 아래에서
  // 키 인덱스를 비우기 **전에** 그 그룹 id 들을 읽어 둔다.
  await safe('clearSkdmDeliveryRecords', async () =>
    clearSkdmDeliveryRecords([...knownGroupIdsForWipe(), ...(await rememberedGroupKeyIds())]),
  );
  await safe('deleteAllGroupKeys', () => deleteAllGroupKeys(knownGroupIdsForWipe()));
  // 방별 로컬 설정 — 고정 · 잠금 PIN · 알림 끄기 · 읽음 커서 · 눌러서 보기. 방 id 는 계정을
  // 가리지 않고 겹친다(일반 1:1 = 상대 username). 남기면 새 계정이 같은 상대와의 방에서
  // 이전 계정이 건 PIN 에 막히거나, 알림을 못 받거나, 이전 계정의 고정·읽음 표시를 물려받는다.
  await safe('PinnedConversations.clearAll', () =>
    usePinnedConversationsStore.getState().clearAll(),
  );
  await safe('clearAllRoomLocks', () => clearAllRoomLocks());
  await safe('NotificationMute.clearAll', () => useNotificationMuteStore.getState().clearAll());
  await safe('ReadReceipts.clearAll', () => useReadReceiptStore.getState().clearAll());
  await safe('TapToReveal.clearAll', () => useTapToRevealStore.getState().clearAll());
  await safe('ModuleGateRoom.clearAll', () => useModuleGateRoomStore.getState().clearAll());
  await safe('ModuleGatePeer.clearAll', () => usePeerModuleGateStore.getState().clearAll());
  await safe('ModuleGateOutbox.clear', () => clearModuleGateOutbox());
  // PC 비누 보낼 목록 — 이전 계정의 상대 아이디 · 봉투가 남지 않게.
  await safe('PcOutbox.clear', () => clearPcOutbox());
  await safe('ModuleGateNotice.reset', () => useModuleGateNoticeStore.setState({ rooms: {} }));
  await safe('ChatDrafts.clearAll', () => useChatDraftStore.getState().clearAll());
  // 모듈 연결 이력 — 이전 계정이 모듈을 언제 붙이고 뗐는지가 설정 화면에 남는다.
  await safe('ModuleConnectionLog.clear', () => useModuleConnectionLog.getState().clear());
  // 연락처로 친구 자동 추가 동의(2026-10-31) — 이전 계정이 켠 값으로 새 계정에게 묻지도 않고 연락처를
  // 보내지 않게. 저장값에 주인이 적혀 있어 남아도 새 계정은 읽지 않지만, 기기에 남길 이유가 없다.
  await safe('ContactAutoAdd.reset', () => resetContactAutoAdd());
}

/**
 * 로그아웃 정리 본체. 지우는 것은 **지금 열려 있는 것**뿐이다 — 아래 각 단계는 전체 삭제
 * (`runLocalDataWipeOnce`)의 같은 번호 단계와 같은 이유로 돈다. 남기는 것:
 *   - 대화 DB(일반 1:1 · 그룹 · 비밀 · 리액션) · Signal identity · 세션 · prekey
 *   - 그룹 마스터키 · 방장 서명키 · 방별 설정 · 3초펑 예약 · "내 메시지 잠금" 설정
 *   - 모듈 페어링 · 바인딩 · 최근 검색 · 일반채팅 미디어 디스크 캐시
 *   - 라임이 봉인 DB(기억 · 판정 · 제안 · 기록) · 라임이 설정
 *   - 보안 파일(계정별 저장분 · 용어 해시 솔트)
 */
async function runSignOutCleanupOnce(): Promise<void> {
  console.warn('[sign-out-cleanup] 🚪 로그아웃 · 소켓 · RAM 비밀 · 핸들만 정리 · 데이터는 남긴다');

  lockEpochSessions();
  clearPendingGroupEpoch();

  // 1. WS 소켓 · 서버 push 차단.
  await safe('kauthorRelaySocket.close', () => kauthorRelaySocket.close());
  await safe('normalMessageSocket.disconnect', () => normalMessageSocket.disconnect());
  await safe('chatSocket.disconnect', () => chatSocket.disconnect());

  // 2. RAM 의 K_author · 대기열 · 생존 기록. 대기열의 프레임은 서버가 ACK 전까지 갖고
  //    있다가 다시 로그인하면 다시 보낸다.
  await safe('KAuthorSessionStore.flushAll', () => {
    useKAuthorSessionStore.getState().flushAll();
  });
  await safe('GroupKAuthorSessionStore.flushAll', () => {
    useGroupKAuthorSessionStore.getState().flushAll();
  });
  await safe('SelfSecretGroupsStore.clear', () => {
    useSelfSecretGroupsStore.getState().clear();
  });
  await safe('CtDoublePendingStore.clear', () => {
    getCtDoublePendingStore().clear();
    clearCtDoubleReplayHandlers();
  });
  await safe('UnknownSenderPending.clear', () => {
    clearUnknownSenderPending();
  });
  await safe('AuthorAliveTracker.clear', () => {
    clearAuthorAliveRecords();
  });
  await safe('RoomPresence.reset', () => {
    // 재실 상태(RAM)만 — "내 메시지 잠금" 설정은 남긴다.
    resetRoomPresence();
    clearModuleIdentityCache();
  });
  await safe('StaleKAuthorRetry.clear', () => {
    resetStaleKAuthorRetryState();
    resetStaleGroupKAuthorRetryState();
  });

  // 2.5. RAM 의 복호된 미디어 · 진행률 · 레거시 방 키.
  await safe('SecretMediaCache.clearAll', () => {
    useSecretMediaCache.getState().clearAll();
  });
  await safe('SecretPlaintextCache.clearAll', () => {
    useSecretPlaintextCache.getState().clearAll();
  });
  await safe('MediaProgressStore.clearAll', () => {
    useMediaProgressStore.getState().clearAll();
  });
  await safe('NormalMediaCache.clearAll', () => {
    useNormalMediaCache.getState().clearAll();
  });
  await safe('useModuleStore wipe', () => {
    const s = useModuleStore.getState();
    s.wipeAllRoomKeys();
    s.setEnabled(false);
    s.setStatus(MODULE_STATUS.off);
  });

  // 2.9. 그룹 키 인덱스 — 나중에 다른 계정이 로그인하면 전체 삭제가 이 인덱스로 그룹 키를
  //      찾아 지운다. 아래 8 단계가 서버 목록 캐시를 비우기 **전에** 적어 둔다.
  await safe('rememberGroupKeyIds', () => rememberGroupKeyIds(knownGroupIdsForWipe()));

  // 3. 비밀 저장소 핸들(K_seal 파생) — 데이터는 남고, 다시 로그인해 모듈을 붙이면 다시 연다.
  await safe('useSecretVaultStore.close', () => useSecretVaultStore.getState().close());

  // 4. 다음 로그인에서 identity · prekey 를 서버에 다시 올리게 한다. 그 사이 같은 계정이
  //    다른 기기에서 로그인했다면 서버 identity 는 그 기기 것이다 — 이 기기 키로 되돌려
  //    놓지 않으면 상대가 보낸 메시지를 하나도 못 연다. 같은 identity 면 서버는 아무것도
  //    바꾸지 않는다(prekey 도 그대로).
  await safe('crypto · 다음 로그인 재등록 표시', () => {
    useCryptoStore.setState({ identityRegistered: false, identityRegistrationRetrying: false });
  });
  await safe('clearIdentityCheckMarker', () => clearIdentityCheckMarker());
  //    모듈 identity · 기기 등록도 같은 이유로 다시 올린다 — "이미 올렸다" 표시만 지운다
  //    (페어링 · 바인딩은 남는다). 같은 계정이 다른 기기에서 로그인하면 서버의 모듈 키가 그
  //    기기 모듈로 바뀌는데, 표시가 남아 있으면 이 기기로 돌아와도 다시 올리지 않아 상대가
  //    내 비밀 메시지의 서명을 검증하지 못했다(에뮬 실측: "Ed25519 signature verify failed").
  await safe('clearUploadedModuleIdentityCache', () => clearUploadedModuleIdentityCache());
  await safe('clearDeviceRegisteredMarker', () => clearDeviceRegisteredMarker());

  // 7. 모듈 연결 · 상대 모듈 표시.
  await safe('resetSecretModuleClient', () => resetSecretModuleClient());
  await safe('useSecretModuleStore reset', () => {
    useSecretModuleStore.setState({
      client: null,
      phase: 'idle',
      error: null,
      connectArmed: false,
    });
  });
  await safe('usePeerModulePresenceStore reset', () => {
    usePeerModulePresenceStore.getState().reset();
  });

  // 7.5. 아이폰 앱 아이콘 숫자 — 로그아웃한 기기에 안읽음 수가 남지 않게.
  await safe('clearAppIconBadge', () => clearAppIconBadge());
  // 홈 화면 위젯 — 이전 계정의 보낸 사람 이름 · 편지 수가 남지 않게.
  await safe('clearHomeWidget', () => clearHomeWidget());
  // 공유 받은 사진 — 다음 계정이 이전 사람의 사진을 물려받으면 안 된다. 보내는 중이던 묶음도 멈춘다.
  await safe('clearShareIntake', () => clearShareIntake());
  // 내 일정 — 사람 이름 · 약속 장소가 들어 있고, 예약된 정시 알림도 함께 취소한다.
  await safe('ScheduleStore.clearAll', () => useScheduleStore.getState().clearAll());
  // 라임이 — 메모리의 제안 · 분석기 · 올린 모델만 비운다(봉인 DB 는 대화처럼 기기에 남는다).
  // 설정(AI 를 켠 방 · 켰던 방 · 휴대폰 캘린더 등)도 남긴다 — DB 의 기억과 수명이 같아야 한다. 켰던 방 표시를
  // 지우면 남은 기억이 메시지 삭제를 따라가지 못한다. 계정이 바뀌면 전체 삭제가 DB 와 함께 지운다.
  await safe('assistantService.resetSession', () => assistantService.resetSession());
  // 보안 파일 — 메모리 사본만 비운다. 저장분(계정별 암호화 MMKV)은 라임이 설정처럼 같은 계정이 다시
  // 로그인하면 이어 쓴다. 계정이 바뀌면 전체 삭제가 솔트와 함께 지운다.
  await safe('PolicyStore.reset', () => usePolicyStore.getState().reset());
  // 보안 확인 — 방마다 이미 알린 목록과 비밀방으로 넘기던 초안(메모리만). 다음 계정에 남지 않게.
  await safe('PolicyRuntime.reset', () => resetPolicyRuntime());

  // 8. 서버 응답 캐시 — 다시 로그인하면 새로 받는다.
  await safe('queryClient.clear', () => queryClient.clear());
  // 친구 아닌 사람까지 모아 둔 사진 주소 · 닉네임 · 고유번호 — 서버 응답 캐시와 같은 수명이다.
  // 남기면 다른 계정이 로그인해도 이전 계정이 본 단톡 멤버 이름이 메모리에 남는다.
  await safe('UserAvatarStore.reset', () => useUserAvatarStore.getState().reset());
  // 차단 목록 동기 사본(2026-10-27) — RAM 사본만 비운다. 남기면 다음 계정이 이전 계정의 차단
  // 목록으로 1:1 메시지를 버린다. 저장분(계정별 MMKV)은 같은 계정이 다시 로그인하면 이어 쓴다.
  await safe('BlockedUsersStore.reset', () => useBlockedUsersStore.getState().reset());
  // 친구 탭 배지의 "본 나를 추가한 사람" RAM 사본 — 저장분(계정별 MMKV)은 같은 계정이 다시
  // 로그인하면 이어 쓴다.
  await safe('NewFollowerSeen.reset', () => useNewFollowerSeenStore.getState().reset());
  // 콕 찌르기(2026-11-11) — 받은 콕 · 열린 콕 채팅(연 글) · 일회용 키. 1회성 방이라 키도 남기지 않는다.
  await safe('PokeStore.reset', () => usePokeStore.getState().reset());
  await safe('clearPokeVault', () => clearPokeVault());

  console.warn('[sign-out-cleanup] ✅ 로그아웃 정리 완료 · 대화 · 키는 이 기기에 남아 있다');
}

async function runLocalDataWipeOnce(options: LocalDataWipeOptions): Promise<void> {
  console.warn('[sign-out-cleanup] 🧹 전체 삭제 시작 · 크립토 · 세션 · 소켓 · SecureStore · 정리');

  lockEpochSessions();
  clearPendingGroupEpoch();

  // 1. WS 소켓 · 서버 push 차단.
  await safe('kauthorRelaySocket.close', () => kauthorRelaySocket.close());
  await safe('normalMessageSocket.disconnect', () => normalMessageSocket.disconnect());
  await safe('chatSocket.disconnect', () => chatSocket.disconnect());

  // 2. K_author RAM cache · 32B zeroize · Map 비움. flushAll · 동기 · try 없음.
  //    1:1 축 + 그룹 축 (groupId, authorId) 둘 다 · 이전 유저의 K_author 가 · 다음
  //    로그인 세션에 · 남으면 안 된다.
  await safe('KAuthorSessionStore.flushAll', () => {
    useKAuthorSessionStore.getState().flushAll();
  });
  await safe('GroupKAuthorSessionStore.flushAll', () => {
    useGroupKAuthorSessionStore.getState().flushAll();
  });
  // 참여 중인 비밀 그룹 목록 (Hall detach revoke fan-out 대상). 이전 유저의
  // 그룹이 남으면 다음 유저가 자석을 뗄 때 남의 그룹에 revoke 를 쏜다.
  await safe('SelfSecretGroupsStore.clear', () => {
    useSelfSecretGroupsStore.getState().clear();
  });

  // 2.4. ct_double pending 큐 · 비움. 큐의 프레임은 K_author 봉인 상태라 평문은
  //      아니지만, 이전 유저 앞으로 온 메시지가 다음 유저 세션에 남아 있다가
  //      같은 authorId 의 K_author 가 도착하면 엉뚱한 계정에서 drain 될 수 있다.
  //      (store docstring 이 "로그아웃 · signOut cleanup · clear 호출" 을 계약으로
  //      명시하는데 배선이 비어 있었다 · 2026-08-06 감사.)
  await safe('CtDoublePendingStore.clear', () => {
    getCtDoublePendingStore().clear();
    clearCtDoubleReplayHandlers();
  });

  // 2.45. Sender Key 미도착 보류 큐 · 비움. ct_double 큐와 같은 이유 — 이전 유저
  //       앞으로 온 그룹 봉투가 다음 유저 세션에 남아 있으면 안 된다.
  await safe('UnknownSenderPending.clear', () => {
    clearUnknownSenderPending();
  });

  // 2.47. 작성자 생존 추적 기록 · 비움. 남겨 두면 다음 유저 세션이 이전 유저가
  //       보던 작성자를 "최근에 살아 있었다" 로 물려받아, 첫 만료 판정이 그만큼
  //       늦어진다. 재생 방어 기준값(boot_counter/uptime)도 계정과 무관하게
  //       섞이면 안 된다.
  await safe('AuthorAliveTracker.clear', () => {
    clearAuthorAliveRecords();
  });

  // 2.48. 낡은 K_author 재시도 표식 · 비움. 영수증 id 는 계정을 넘나들지 않지만,
  //       남겨 두면 세션이 길어질수록 Set 이 단조 증가한다 (메모리 누수).
  // 2.49. 3초펑 예약 · 저장본까지 비운다. 다음 유저 세션이 이전 유저의 예약을
  //       물려받으면 남의 메시지를 지우려 든다.
  await safe('TtlSchedule.clear', () => {
    cancelAllTtl();
  });

  // 2.495. "내 메시지 잠금" 설정 + 재실 상태. 다음 유저 세션이 이전 유저의 방을
  //        "들어가 있다" 로 물려받으면 남의 이름으로 회수 신호를 쏘게 된다.
  await safe('Copresence.reset', () => {
    useCopresenceStore.getState().resetMine();
    resetRoomPresence();
    // 상대 모듈 pub 캐시도 비운다 — 남겨 두면 다음 유저가 남의 캐시를 본다.
    clearModuleIdentityCache();
  });

  await safe('StaleKAuthorRetry.clear', () => {
    resetStaleKAuthorRetryState();
    resetStaleGroupKAuthorRetryState();
  });

  // 2.5. RAM 미디어 평문 캐시 · zeroize. 복호된 사진/영상 바이트가 · RAM 에만 살지만
  //      로그아웃 후 · 다음 유저 세션까지 · 살아남으면 안 된다 (settings 경로의
  //      performLogout 은 · 자체적으로 clearAll 하지만 · 401 강제 signOut 등 · 이
  //      경로만 · 타는 케이스가 있다).
  await safe('SecretMediaCache.clearAll', () => {
    useSecretMediaCache.getState().clearAll();
  });

  // 2.5b. option-b 미디어 평문 RAM 캐시 (2026-08-18 신설 · 방 수명). 방을 나가면
  //       방 축으로 지워지지만, 방에 머문 채 401 로 튕기는 경로가 있어 여기도 막는다.
  await safe('SecretPlaintextCache.clearAll', () => {
    useSecretPlaintextCache.getState().clearAll();
  });

  // 2.6. 미디어 진행률 링 엔트리 + 취소 콜백. 엔트리 회수를 전부 컴포넌트 언마운트에
  //      의존하면, 언마운트 뒤 늦게 도착한 실패나 남은 취소 콜백이 계정이 바뀌어도
  //      살아남는다. 취소 콜백의 클로저는 AbortController 와 훅 클로저(messageId
  //      바이트)를 붙잡고 있어 이전 계정의 메시지 식별자가 RAM 에 남는다.
  //      `clearAll` 이 콜백 맵까지 비우므로 한 줄이면 된다.
  await safe('MediaProgressStore.clearAll', () => {
    useMediaProgressStore.getState().clearAll();
  });

  // 2.7. 일반채팅 미디어 RAM 캐시 — **복호된 평문 바이트**다. 비밀채팅 쪽
  //      (`useSecretMediaCache`)만 비우고 이쪽을 빠뜨리고 있었다.
  await safe('NormalMediaCache.clearAll', () => {
    useNormalMediaCache.getState().clearAll();
  });

  // 2.8. 레거시 모듈 store — per-sender 32B 방 키가 zeroize 없이 RAM 에 남았다.
  //      `wipeAllRoomKeys` 가 일괄 `.fill(0)` 한다. 상태도 off 로 되돌린다 — 안 그러면
  //      로그인 화면으로 튕긴 뒤에도 status 가 ready 로 남아, 재로그인 시 모듈 게이트가
  //      실제로 붙지 않은 모듈을 붙은 것으로 보고 통과시킨다.
  await safe('useModuleStore wipe', () => {
    const s = useModuleStore.getState();
    s.wipeAllRoomKeys();
    s.setEnabled(false);
    s.setStatus(MODULE_STATUS.off);
  });

  // 2.9. 그룹 마스터키 · 방장 서명키는 여기서 지우지 **않는다** — 같은 계정이 다시
  //      로그인하면 계속 써야 한다. 다른 계정이 로그인할 때 `runAccountSwitchCleanup` 이
  //      지울 수 있게 지금 아는 그룹 id 만 인덱스에 적어 둔다(SecureStore 는 열거가 안 된다).
  //      아래 4 · 8 단계가 그룹 요약과 서버 목록 캐시를 비우기 **전에** 해야 id 를 얻는다.
  await safe('rememberGroupKeyIds', () => rememberGroupKeyIds(knownGroupIdsForWipe()));

  // 3. Secret vault · SessionStore + PrekeyStore (SQLCipher) · handle 종료.
  await safe('useSecretVaultStore.close', () => useSecretVaultStore.getState().close());
  await safe('deleteAllEpochDatabases', () => deleteAllEpochDatabases());

  // Close/purge message DBs while their master key is still present. The crypto
  // reset below waits for any bootstrap, closes session/prekey DBs, then drops key.
  //    ⚠️ 일반채팅은 **파일만 지우면 부족하다** (2026-09-13). DAO 가 복호해 둔 평문이
  //    `messagesByConversation` · `conversationSummaries` 맵에 그대로 남고, DAO 핸들도
  //    열린 채 스토어에 박혀 있다. 즉 파일은 없는데 **이전 계정의 대화 본문은 RAM 에
  //    살아 있는** 상태가 된다. rows wipe → handle close → 파일 삭제까지 한 묶음으로
  //    하는 purge 함수가 이미 있었는데 아무도 부르지 않아 죽어 있었다.
  await safe('purgeNormalSignalPersistence', () => purgeNormalSignalPersistence());
  await safe('purgeNormalGroupPersistence', () => purgeNormalGroupPersistence());
  //    리액션도 같다 — 키가 master 파생이라 다음 로그인 때 열리지 않을 뿐, 같은 앱
  //    세션 안에서는 RAM 미러와 핸들이 그대로다.
  await safe('purgeMessageReactionsPersistence', () => purgeMessageReactionsPersistence());
  //    비밀 1:1 + 그룹 · DAO rows wipe → pending 평문 zeroize → handle close → 파일
  //    삭제. 그룹 DAO 가 · 같은 파일을 · 공유하므로 · 그룹 close 를 · 먼저 · 한 뒤 ·
  //    1:1 purge 가 · 파일 삭제까지 · 담당. (원래는 · 파일 삭제만 · 하고 · 열린 handle
  //    과 pending 평문이 · 남았었다.)
  await safe('purgeSecretGroupPersistence', () => purgeSecretGroupPersistence());
  await safe('purgeSecretSignalPersistence', () => purgeSecretSignalPersistence());
  await safe('deleteSecretDatabase (legacy)', () => deleteSecretDatabase());
  //    레거시 비밀 저장소 + **오프라인 대화 목록 캐시**. 예전엔 설정 화면의 로그아웃 버튼만
  //    이걸 불러서, 다른 경로(강제 로그아웃 → 다른 계정 로그인)에서는 이전 계정의 목록
  //    캐시가 남았다.
  await safe('purgeSecretPersistence', () => purgeSecretPersistence());

  await safe('useCryptoStore.reset', () => useCryptoStore.getState().reset());

  // 6. Module · SecureStore · 전량 wipe. TOFU · pairing_fingerprint · identity_pub trusted ·
  //    upload dedup marker · module binding (BLE address + fingerprint) · 모두 · 제거.
  //    다음 · 로그인 · 첫 · 페어링 · fresh TOFU.
  await safe('clearStoredTrustedIdentityPub', () => clearStoredTrustedIdentityPub());
  await safe('clearModuleRegistrationHistory', () => clearModuleRegistrationHistory());
  await safe('clearStoredFingerprint', () => clearStoredFingerprint());
  await safe('clearStoredSerialHint', () => clearStoredSerialHint());
  await safe('clearStoredKnownDevice', () => clearStoredKnownDevice());
  // 초기화 코드 사본 — 다음 로그인 유저에게 이전 유저의 코드가 보이면 그 유저가
  // 모듈을 초기화(파괴)할 수 있다. 카드가 최종 보관처이므로 사본 삭제는 안전하다.
  await safe('clearStoredResetCode', () => clearStoredResetCode());
  await safe('clearUploadedModuleIdentityCache', () => clearUploadedModuleIdentityCache());
  await safe('clearModuleBinding', () => clearModuleBinding());
  await safe('clearDeviceRegisteredMarker', () => clearDeviceRegisteredMarker());

  // 6.5. 최근 검색 기록 (MMKV) — 비밀은 아니지만 **이전 계정이 누구와 대화했는지**가
  //      그대로 남는다. 같은 폰을 다음 사람이 쓰면 검색창을 여는 것만으로 보인다.
  await safe('clearRecentChatSearches', () => clearRecentChatSearches());
  await safe('clearRecentSearches', () => clearRecentSearches());
  await safe('FriendGroups.clear', () => useFriendGroupsStore.getState().clear());
  // 픽셀 캐릭터 조합과 보관해 둔 원본 사진 — 사진 복사본이라 이전 계정 몫을 남기지 않는다.
  await safe('clearAllCharacterData', () => clearAllCharacterData());

  // 6.55. 방별 로컬 설정(고정 · 잠금 PIN · 알림 끄기 · 읽음 커서 · 눌러서 보기)과 모듈 연결
  //       이력은 여기서 지우지 않는다 — 같은 계정이 다시 로그인하면 그대로 써야 한다(기존
  //       동작). 다른 계정이 로그인할 때 `runAccountSwitchCleanup` 이 지운다.
  // 6.57. 아직 전달되지 않은 비밀 1:1 폭파 지시(`pending-secret-blasts`)는 여기서 지우지
  //       **않는다**. 다른 기기 로그인 · 토큰 만료로 튕길 때마다 지우면 상대 폰에 방이 영구히
  //       남는 원래 버그로 돌아간다. 지시에는 보낸 계정이 적혀 있어 그 계정일 때만 다시
  //       보내고, 다른 계정이 로그인하면 `usePendingSecretBlastRetry` 가 이전 계정 몫을 지운다.

  // 6.6. 디스크에 남은 미디어 임시파일. 부팅 때 한 번 도는 청소를 로그아웃에서도
  //      돌린다 — 로그아웃은 "이 폰에서 이 계정의 흔적을 지우는" 시점이라 부팅보다
  //      오히려 여기가 더 맞다.
  //
  //      ⚠️ 일반채팅 미디어(`normal-media-*`)는 부팅 청소가 **일부러 남긴다**(재다운로드
  //      를 아끼려는 캐시다). 그래서 로그아웃 전용으로 따로 지운다 — 그건 복호된
  //      평문이고, 계정이 바뀐 뒤에도 디스크에 남을 이유가 없다.
  await safe('purgeMediaCacheForSignOut', () => purgeMediaCacheForSignOut());

  // 7. Zustand · 인메모리 · store · 참조 초기화. secret module client · phase · idle 로.
  //    Bootstrap · 다음 · 부팅 시 · 재실행 · 상위 · effect · 자동 · 재트리거.
  //
  // ⚠️ store 만 비우면 부족하다 (2026-08-25). provider 는 클라이언트를 **모듈 수준
  // 변수에 캐시**하고, real 클라이언트는 생성 시점의 계정 이름을 들고 있다. 앱을
  // 종료하지 않고 A 로그아웃 → B 로그인 하면 그 객체가 그대로 재사용되어, 이후
  // 미바인딩 모듈을 최초 등록할 때 **A 의 계정 해시가 모듈에 박힌다.** 모듈에 한 번
  // 기록되면 초기화 전에는 바뀌지 않는다.
  //
  // 접근 권한 자체는 device 키(폰)로 판정되므로 안전하지만, 계정 이름표가 틀리면
  // GET_OWNER_INFO 가 엉뚱한 값을 돌려주고, 서버 소유 증명(설계서 §18.4)을 붙이는
  // 순간 실제 문제가 된다.
  await safe('resetSecretModuleClient', () => resetSecretModuleClient());
  await safe('useSecretModuleStore reset', () => {
    // connectArmed 도 내린다 — 다음 로그인도 탭 화면 진입 후 5초를 다시 기다린다.
    useSecretModuleStore.setState({
      client: null,
      phase: 'idle',
      error: null,
      connectArmed: false,
    });
  });
  // 상대 모듈 presence (헤더 점) · 표시용이라 비밀은 아니지만 · 다음 로그인 유저에게
  // 이전 유저의 상대 판정이 남아 보이면 안 된다.
  await safe('usePeerModulePresenceStore reset', () => {
    usePeerModulePresenceStore.getState().reset();
  });

  // 8. TanStack Query · 서버 응답 캐시 · 완전 clear · 다음 · 로그인 · 다른 · 유저 · 데이터로 ·
  //    뒤섞이지 · 않도록.
  await safe('queryClient.clear', () => queryClient.clear());
  await safe('UserAvatarStore.reset', () => useUserAvatarStore.getState().reset());
  // 차단 목록 동기 사본 · "본 나를 추가한 사람"(2026-10-27) — 이전 계정의 차단 목록으로 새 계정의
  // 메시지를 버리거나 이전 계정의 기록이 배지에 섞이지 않게. 둘 다 저장분(모든 계정)까지 지운다.
  await safe('clearAllBlockedUsers', () => clearAllBlockedUsers());
  await safe('clearAllNewFollowerSeen', () => clearAllNewFollowerSeen());
  await safe('PokeStore.reset', () => usePokeStore.getState().reset());
  await safe('clearPokeVault', () => clearPokeVault());
  // 안읽음 배지 — 이전 계정의 숫자가 새 계정 탭에 남지 않게. 앱을 다시 켜도 남도록 저장해
  // 두므로(2026-10-21) 메모리와 저장본을 함께 지운다.
  await safe('UnreadStore.reset', () => useUnreadStore.getState().clearAll());
  // 내가 남긴 강퇴 · 초대 줄(보안 저장소) — 이전 계정의 방 기록이 남지 않게.
  await safe('clearAllOwnNotices', () => clearAllOwnNotices());
  // 메모리에 떠 있는 안내줄(나감 · 초대)도 — 남겨 두면 새 계정 메모리에 이전 계정의 방 이름 ·
  // 사람 이름이 남는다(2026-10-21 · 계정 전환 실기기 확인).
  await safe('SystemNoticeStore.reset', () => useSystemNoticeStore.setState({ byRoom: {} }));
  await safe('clearAppIconBadge', () => clearAppIconBadge());
  // 홈 화면 위젯 — 이전 계정의 보낸 사람 이름 · 편지 수가 남지 않게.
  await safe('clearHomeWidget', () => clearHomeWidget());
  // 공유 받은 사진 — 다음 계정이 이전 사람의 사진을 물려받으면 안 된다. 보내는 중이던 묶음도 멈춘다.
  // 로그인 직전이면 메모리만 비운다(`keepPendingShares`).
  await safe('clearShareIntake', () =>
    options.keepPendingShares === true ? resetShareIntakeMemory() : clearShareIntake(),
  );
  // 내 일정 — 사람 이름 · 약속 장소가 들어 있고, 예약된 정시 알림도 함께 취소한다.
  await safe('ScheduleStore.clearAll', () => useScheduleStore.getState().clearAll());
  // 연락처로 친구 자동 추가 동의 · 맞춘 시각(2026-10-31) — 계정 전환과 같은 이유(`runAccountSwitchCleanup`).
  await safe('ContactAutoAdd.reset', () => resetContactAutoAdd());
  // 라임이 — 방별 기억 · 판정 · 제안 · 기록 DB 를 파일째 지운다.
  await safe('assistantService.wipeAll', () => assistantService.wipeAll());
  // 라임이 설정(AI 를 켠 방 목록 등) — DB 와 같이 지운다. 로그아웃 없이 다른 계정으로 들어올 때도 이전 계정 방
  // 키가 남지 않게.
  await safe('AssistantSettings.clearAll', () => useAssistantSettingsStore.getState().clearAll());
  // 보안 파일 — 모든 계정의 저장분 · 저장소 열쇠 · 용어 해시 솔트 · 메모리.
  await safe('clearAllPolicyData', () => clearAllPolicyData());
  await safe('PolicyRuntime.reset', () => resetPolicyRuntime());

  console.warn('[sign-out-cleanup] ✅ 전체 삭제 완료 · 다음 · 로그인 · fresh 상태 · 준비');
}
