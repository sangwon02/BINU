import { encodeMediaRefPayload } from '@/features/media/media-envelope';
import * as mediaImageSource from '@/features/media/media-image-source';
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
  type RenderResult,
} from '@testing-library/react-native';
import React, { type ReactElement } from 'react';
import {
  Alert,
  AppState,
  FlatList,
  StyleSheet as RNStyleSheet,
  type AppStateStatus,
} from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import * as pullHooks from '@/features/jumpjump/message-pull';
import { presentNormalRow } from '@/features/chats/normal-sealed-present';
import { sealNormalBody } from '@/features/chats/normal-sealed-envelope';
import { AccessibilityInfo } from 'react-native';
import { useMotionStore } from '@/features/pixel-character/motion/motion-store';
import { motionRoomKey } from '@/features/pixel-character/motion/use-chat-motions';
import { useAuthStore } from '@/store/auth-store';
import * as haptics from '@/lib/haptics';
import { assistantService } from '@/features/assistant/assistant-service';
import { useAssistantSettingsStore } from '@/features/assistant/assistant-settings-store';
import { useAssistantStore } from '@/features/assistant/assistant-store';
import {
  ALERT_MS,
  POLICY_FOLD_MS,
  POLICY_SAY_AT_MS,
  POLICY_SAY_MS,
  POLICY_SCROLL_MS,
} from '@/features/assistant/companion/companion-model';
import { LIME_ROW } from '@/features/assistant/companion/lime-policy-say';
import type { Suggestion } from '@/features/assistant/suggestion';
import { usePolicySessionStore } from '@/features/policy/check/policy-session-store';
import { useChatDraftStore } from '@/features/chats/chat-draft-store';
import { POLICY_PAUSE_MS } from '@/features/policy/check/use-policy-composer-check';

import { useToastStore } from '@/components/toast';
import { decodeEditBodyText, encodeEditBodyText } from '@/features/chats/message-edit';
import { decodeReplyBodyText, encodeReplyBodyText } from '@/features/chats/normal-reply-body-codec';
import { applyTypingEvent, useTypingStore } from '@/features/chats/typing';
import { decodeCommentBodyText, encodeCommentBodyText } from '@/features/chats/message-comment';
import { COMPOSER_BAR_PAD } from '@/features/chats/composer-metrics';
import { INLINE_VIDEO_MAX_BYTES } from '@/features/media/large-media-policy';
import { useBlockedUsersStore } from '@/features/friends/blocked-users-store';
import { useMessageReactionsStore } from '@/features/chats/message-reactions-store';
import {
  __resetModuleGateNotice,
  noteGatedSendWithoutModule,
} from '@/features/chats/module-gate-notice';
import { useModuleGateRoomStore } from '@/features/chats/module-gate-room-store';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import { STICKER_PACKS } from '@/features/stickers/sticker-catalog';
import { useLanguageStore } from '@/features/i18n/language-store';
import { formatNormalMessageTime, type NormalMessage } from '@/features/chats/normal-chat-model';
import { SHARE_ROOM_KIND, type ShareRoomKind } from '@/features/share/share-intake-model';
import { useShareIntakeStore } from '@/features/share/share-intake-store';
import type { UseNormalConversationLive } from '@/features/chats/use-normal-conversation';

/**
 * Phase 1 M9 · B2 — E2EE 일반 채팅 스레드 렌더/조작 테스트.
 *
 * 스레드는 파이프라인 훅 (`useNormalConversation`) 만 mock 하고, 나머지 순수
 * 로직 (`messageOptions`/`sortNormalMessages`) 은 그대로 사용해 UI 배선을 검증한다.
 * 조작 3가지:
 *   1. 메시지 렌더 (내 것 · 상대 것 · failed).
 *   2. 전송: input clear + hook.sendMessage 호출.
 *   3. 재시도: onRetry 콜백에 메시지 id 전달.
 */

// Hook mock — 각 테스트가 messages / spies 를 갈아끼울 수 있도록 factory 로.
// 이름 접두어 `mock` 은 jest 의 mock factory scope 규칙(변수는 mock* 접두여야
// 참조 가능) 을 만족시킨다.
const mockHookState: {
  messages: NormalMessage[];
  lastPeerUserId: string;
  sendReady: boolean;
  sendMessage: jest.Mock;
  sendMediaMessage: jest.Mock;
  retryMessage: jest.Mock;
  markRead: jest.Mock;
} = {
  messages: [],
  lastPeerUserId: '',
  sendReady: true,
  sendMessage: jest.fn(async (_text: string) => undefined),
  sendMediaMessage: jest.fn(async (_input: unknown) => undefined),
  retryMessage: jest.fn(async (_messageId: string) => undefined),
  markRead: jest.fn(() => undefined),
};

// 아바타 리졸버는 친구 목록 쿼리를 탄다 — 이 스위트는 스레드 렌더/조작만 보므로
// 다른 데이터 훅들과 같은 규율로 mock 한다(QueryClientProvider 를 끌고 오지 않는다).
jest.mock('@/features/friends/use-avatar-resolver', () => ({
  useAvatarResolver: () => () => null,
}));

// 접속 배지 리졸버도 같은 친구 목록 쿼리를 탄다 — 안 막으면 QueryClient 없이 돈다.
jest.mock('@/features/friends/use-online-resolver', () => ({
  useOnlineResolver: () => () => false,
}));

// 표시명 리졸버도 친구 목록 쿼리를 탄다. 1:1 스레드가 헤더 제목 폴백으로 쓰기 시작해서
// 같은 규율로 mock 한다 — 없으면 `No QueryClient set` 으로 렌더 단계에서 죽는다.
// ⚠️ 항등 함수를 돌려주면 안 된다 — 아이디가 그대로 찍혀도 테스트가 통과해 버려서
// 이 스위트가 막으려는 바로 그 회귀를 못 잡는다. 'bob' 만 닉네임이 있는 맵을 준다.
// 2026-10-27: 1:1 헤더 폴백이 친구가 아닌 사람까지 찾는 `useUserDisplayName` 으로 바뀌었다 —
// 팩토리에 그 export 도 있어야 한다(없으면 `is not a function`). 친구 캐시만 보는
// `useDisplayName` 은 친구('bob')만 알고, `useUserDisplayName` 은 친구가 아닌 'stranger' 도
// 안다(앱 공용 저장소 · 프로필 조회) — 스레드가 어느 쪽을 쓰는지 테스트가 가를 수 있게.
jest.mock('@/features/friends/use-display-name', () => ({
  useDisplayName: () => (username: string) => (username === 'bob' ? '밥형' : username),
  useRoomDisplayName: () => (username: string) => (username === 'bob' ? '밥형' : username),
  useUserDisplayName: () => (username: string) =>
    username === 'bob' ? '밥형' : username === 'stranger' ? '낯선이' : username,
}));

// 상대와의 관계(2026-10-27) — 실물은 친구 · 요청 · 차단 목록 쿼리(React Query)를 탄다. 다른
// 데이터 훅과 같은 규율로 mock 하고, 배너 · 입력창 잠금 · 비밀 채팅 공유 테스트가 값을 바꿔 끼운다.
// 기본값은 "아직 모름 · 옛 서버" — 예전 화면 그대로다.
const mockPeer: { relation: string; capable: boolean } = { relation: 'unknown', capable: false };
jest.mock('@/features/friends/use-peer-relation', () => ({
  usePeerRelation: () => ({
    relation: mockPeer.relation,
    incomingRequestId: null,
    capable: mockPeer.capable,
  }),
}));

// 상대의 공개 여부(2026-10-29) — 실물은 프로필 쿼리(React Query)다. 같은 규율로 mock 한다.
// 실물처럼 `enabled` 가 거짓이면 null(묻지 않음)이다 — 스레드가 언제 묻는지(`needsPeerPrivacy`)도
// 같이 본다. 기본값은 모름(null) — 예전 화면 그대로다.
const mockPeerPrivacy: { isPrivate: boolean | null; calls: [string, boolean][] } = {
  isPrivate: null,
  calls: [],
};
jest.mock('@/features/friends/use-peer-privacy', () => ({
  usePeerPrivacy: (username: string, enabled: boolean) => {
    mockPeerPrivacy.calls.push([username, enabled]);
    return enabled ? mockPeerPrivacy.isPrivate : null;
  },
}));

// 배너의 추가 · 차단 · 차단 해제 — 실물은 React Query mutation 이다. 부른 값만 본다.
const mockRelationActions = {
  follow: jest.fn(),
  unfollow: jest.fn(),
  block: jest.fn(),
  unblock: jest.fn(),
};
jest.mock('@/features/friends/use-relation-actions', () => ({
  useRelationActions: () => ({
    follow: (...args: unknown[]) => mockRelationActions.follow(...args),
    unfollow: (...args: unknown[]) => mockRelationActions.unfollow(...args),
    block: (...args: unknown[]) => mockRelationActions.block(...args),
    unblock: (...args: unknown[]) => mockRelationActions.unblock(...args),
    following: false,
    unfollowing: false,
    blocking: false,
    unblocking: false,
    isSubmitting: false,
  }),
}));

// 읽음 영수증 훅은 시그널 mutation(React Query)을 탄다. 이 스위트는 렌더/전송/재시도만
// 보므로 다른 데이터 훅과 같은 규율로 mock 한다 — 커서 로직 자체는
// read-receipts.test.ts 가 순수 함수로 고정한다.
// 안읽음 수는 기본 0 — 말풍선마다 배지가 서는지 보는 테스트만 바꿔 끼운다.
const mockUnread: { of: (m: NormalMessage) => number } = { of: () => 0 };
const mockReadReceiptsArgs: { latestSeenTs?: number; inferUpTo?: number }[] = [];
jest.mock('@/features/chats/use-read-receipts', () => {
  const actual = jest.requireActual('@/features/chats/use-read-receipts');
  return {
    useReadReceipts: (args: { latestSeenTs?: number }) => {
      mockReadReceiptsArgs.push(args);
      return (m: NormalMessage) => mockUnread.of(m);
    },
    latestTimestamp: () => 0,
    peerMessagesOf: () => [],
    readCursorBeforeLocked: actual.readCursorBeforeLocked,
  };
});

// 방 정책은 React Query 를 탄다. 이 스위트는 렌더/전송/재시도만 보므로 다른 데이터
// 훅과 같은 규율로 mock 한다 — 정책 소비 자체는 room-policy 테스트가 고정한다.
// 사라지는 메시지 · 눌러서 보기 · 화면 잠금을 바꿔 끼우는 테스트가 있어(2026-10-31) 값을 밖에 둔다.
const mockPolicy = { disappearAfterSec: 0, tapToRevealEnabled: false, screenLockRequired: false };
jest.mock('@/features/chats/use-room-policy', () => ({
  useRoomPolicy: () => ({
    disappearAfterSec: mockPolicy.disappearAfterSec,
    readReceiptEnabled: true,
    tapToRevealEnabled: mockPolicy.tapToRevealEnabled,
    blockDownload: false,
    screenLockRequired: mockPolicy.screenLockRequired,
  }),
}));

// 사라지는 메시지 훅은 시그널 mutation(React Query)을 탄다. 이 스위트는 렌더/전송/재시도만
// 보므로 다른 데이터 훅과 같은 규율로 mock 한다 — 동작 자체는 disappearing-messages 테스트가
// 고정한다.
// 사라지는 메시지 타이머를 어느 메시지에 거는지 본다(2026-10-31) — 수정본에는 방 타이머가 아니라
// 원본이 남은 시간만 건다. 원본의 남은 시간은 테스트가 정한다(`mockRemainingSec` · 없으면 0).
const mockDisappearOnSend = jest.fn();
const mockRemainingSec = new Map<string, number>();
jest.mock('@/features/chats/disappearing-messages', () => ({
  useDisappearOnSend: () => mockDisappearOnSend,
  deleteDisappearedMessage: jest.fn(),
  disappearRemainingSec: (messageId: string) => mockRemainingSec.get(messageId) ?? 0,
  forgetDisappearDeadline: jest.fn(),
  parseDisappearSeconds: () => 0,
  parseDisappearIsSecret: () => true,
  DISAPPEAR_SIGNAL: 'disappear',
}));

// usePostSignal 은 React Query mutation 을 탄다 — 삭제/공감 액션시트 배선을 위해
// 스레드가 이 훅을 렌더 중 호출한다. 위 데이터 훅들과 같은 규율로 mock 해
// QueryClientProvider 를 끌고 오지 않는다.
// 신호 하나하나를 보려고 한 벌만 둔다(2026-10-31 · 수정본 줄 삭제 신호).
const mockPostSignalMutate = jest.fn();
jest.mock('@/api/hooks/useMessages', () => ({
  usePostSignal: () => ({ mutate: mockPostSignalMutate }),
}));

// 보내기 효과음 — 네이티브 오디오 없이 "언제 울리는지" 만 센다(소리 규칙은 `send-sound.test.ts`).
const mockPlaySendSound = jest.fn();
jest.mock('@/features/chats/send-sound', () => ({
  playSendSound: () => mockPlaySendSound(),
}));

jest.mock('@/features/chats/use-normal-conversation', () => ({
  useNormalConversation: (
    _conversationId: string,
    peerUserId: string,
  ): UseNormalConversationLive => ({
    // 스레드가 무엇을 상대로 잡았는지 — 이 값이 곧 일반 1:1 의 메시지 저장 키다.
    ...((mockHookState.lastPeerUserId = peerUserId), {}),
    messages: mockHookState.messages,
    sendMessage: mockHookState.sendMessage,
    sendMediaMessage: mockHookState.sendMediaMessage,
    retryMessage: mockHookState.retryMessage,
    markRead: mockHookState.markRead,
    sendReady: mockHookState.sendReady,
  }),
}));

// 라임이 — 스레드가 넘기는 목록만 적어 두고 훅은 그대로 돌린다(일반 보호로 가린 글이 본문 없이 가는지 본다).
const mockLimeMessages: { messageId: string; bodyText: string | null }[][] = [];
// 보안 확인 시험만 "AI 를 켠 방" 으로 보이게 한다 — 라임이 엔진(분석 DB)은 돌리지 않고 라임이 무대만 켠다.
const mockLimeAiOn = { value: false };
jest.mock('@/features/assistant/companion/use-lime-room', () => {
  const actual = jest.requireActual('@/features/assistant/companion/use-lime-room');
  const scope = jest.requireActual('@/features/assistant/companion/companion-scope');
  return {
    ...actual,
    useLimeRoom: (args: {
      roomId: string;
      roomTitle: string | null;
      messages: { messageId: string; bodyText: string | null }[];
      scrollToLatest?: () => void;
    }) => {
      mockLimeMessages.push(args.messages);
      const room = actual.useLimeRoom(args);
      // 훅 순서가 바뀌지 않게 늘 부른다(꺼 두면 아무것도 그리지 않는다).
      const companion = scope.useCompanionController({
        roomId: args.roomId,
        roomTitle: args.roomTitle,
        enabled: mockLimeAiOn.value,
        scrollToLatest: args.scrollToLatest,
      });
      return mockLimeAiOn.value ? { ...room, aiOn: true, jumpJumpAllowed: false, companion } : room;
    },
  };
});

// useNormalMediaSend · isolated mock so the picker + upload path can be driven
// deterministically from the test. Default: idle · sendMedia returns null so
// the sendMediaMessage sibling doesn't fire.
const mockMediaSendState: {
  uploading: boolean;
  beginPreflight: jest.Mock;
  sendMedia: jest.Mock;
} = {
  uploading: false,
  beginPreflight: jest.fn(),
  sendMedia: jest.fn(async (_picked: unknown) => null),
};

jest.mock('@/features/chats/use-normal-media-send', () => ({
  useNormalMediaSend: () => ({
    // 화면이 파일을 읽기 전에 진행률 자리를 잡는다 — 실제 훅과 같은 계약.
    beginPreflight: mockMediaSendState.beginPreflight,
    cancelPreflight: jest.fn(),
    uploading: mockMediaSendState.uploading,
    error: null,
    readLastError: () => null,
    sendMedia: mockMediaSendState.sendMedia,
  }),
}));

// 대용량 동영상 훅 — attachBusy(= uploading || largeVideo.progress !== null) 배선을
// 검증하려면 진행 상태를 테스트에서 주입할 수 있어야 한다. 실제 훅은 청크 암호화
// 네이티브 모듈을 타므로 다른 데이터 훅과 같은 규율로 mock 한다.
const mockLargeVideoState: {
  progress: { phase: 'encrypting' | 'uploading'; fraction: number } | null;
  prepareLargeVideo: jest.Mock;
} = {
  progress: null,
  prepareLargeVideo: jest.fn(async () => null),
};

jest.mock('@/features/chats/use-normal-large-video-send', () => ({
  useNormalLargeVideoSend: () => ({
    progress: mockLargeVideoState.progress,
    error: null,
    failureReason: null,
    readFailureReason: () => null,
    prepareLargeVideo: mockLargeVideoState.prepareLargeVideo,
  }),
}));

// 3초펑 스케줄러 — 실제 모듈은 SecureStore 저장 + setTimeout 을 걸어 테스트 밖으로
// 타이머가 샌다. 스레드가 부르는 두 함수만 spy 로 갈아끼운다 (나머지는 실제 구현).
const mockTtlSchedule = {
  scheduleTtlDelete: jest.fn(),
  startTtlForMessage: jest.fn(),
  pendingTtlMessageIds: jest.fn((_conversationId: string): string[] => []),
};
jest.mock('@/features/chats/ttl-schedule', () => {
  const actual = jest.requireActual('@/features/chats/ttl-schedule');
  return {
    ...actual,
    scheduleTtlDelete: (...args: unknown[]) => mockTtlSchedule.scheduleTtlDelete(...args),
    startTtlForMessage: (...args: unknown[]) => mockTtlSchedule.startTtlForMessage(...args),
    pendingTtlMessageIds: (id: string) => mockTtlSchedule.pendingTtlMessageIds(id),
  };
});

// 삭제 액션이 도달하는 로컬 스토어 — 확인 단계 **전에는** 절대 불리면 안 된다는
// 계약을 spy 로 고정한다 (실제 스토어는 SQLCipher 를 탄다).
const mockSignalStoreDeleteMessage = jest.fn(async (_conv: string, _id: string) => undefined);
// 수정본 줄 찾기(2026-10-31 · `edit-row-cascade.ts`) · 막 보낸 수정본의 상태(실패면 알린다).
const mockFindEditRowIds = jest.fn(
  async (_conv: string, _target: string, _author: string): Promise<string[]> => [],
);
const mockStoreRows = new Map<string, { messageId: string; status: string }[]>();
jest.mock('@/features/chats/normal-signal-message-store-instance', () => {
  // 스레드가 훅으로도 구독한다(쪽 단위 읽기의 "더 오래된 쪽이 남았나") — 셀렉터를 받는 함수 +
  // getState 를 둘 다 흉내 낸다. 이 스위트의 방은 전부 한 쪽 안이라 늘 "남은 쪽 없음" 이다.
  const state = {
    deleteMessage: mockSignalStoreDeleteMessage,
    dao: { findEditRowIds: mockFindEditRowIds },
    messagesByConversation: mockStoreRows,
    olderByConversation: new Map<string, boolean>(),
    rowRevisions: new Map<string, number>(),
    loadOlderConversation: async () => 0,
    loadEntireConversation: async () => [],
    releaseOlderConversation: () => undefined,
  };
  const useNormalSignalMessageStore = (selector: (s: typeof state) => unknown) => selector(state);
  useNormalSignalMessageStore.getState = () => state;
  return { useNormalSignalMessageStore };
});

// Picker mock — 사진은 `pickNormalImages`(고르기) + `readPickedImage`(읽기)다. 아래
// mock 은 이 값을 "고른 결과 = 읽은 결과" 로 돌려준다(배열이면 여러 장). The picker
// error type is re-exported unchanged so `instanceof` checks in the thread's catch
// block resolve against the real class.
const mockPickNormalImage = jest.fn(async () => null as unknown);
// 동영상 픽커 — 인라인(작은 파일) 분기의 fileName 배선을 검증하기 위해 주입 가능하게.
const mockPickNormalVideoRef = jest.fn(async () => null as unknown);
jest.mock('@/features/media/normal-media-picker', () => {
  const actual = jest.requireActual('@/features/media/normal-media-picker');
  return {
    ...actual,
    // 사진은 여러 장 고르기(`pickNormalImages`) → 한 장씩 읽기(`readPickedImage`) 다.
    // 테스트는 "고른 결과 = 읽은 결과" 로 둬서 한 장 경로를 예전 그대로 검증한다.
    pickNormalImages: async () => {
      const picked = await mockPickNormalImage();
      if (picked === null) return null;
      return Array.isArray(picked) ? picked : [picked];
    },
    readPickedImage: async (asset: unknown) => asset,
    pickNormalVideoRefs: async () => {
      const picked = await mockPickNormalVideoRef();
      return picked === null ? [] : [picked];
    },
  };
});

// 동영상 인라인 분기가 URI 에서 바이트를 읽는 경로 — 네이티브 파일시스템 없이 고정값.
jest.mock('@/features/media/read-picked-bytes', () => ({
  readPickedBytes: jest.fn(async (_uri: string) => new Uint8Array([9, 9, 9, 9])),
}));

// Sentinel-encoded media rows route to `NormalMediaMessageBubble`, which pulls
// expo-image / expo-file-system / expo-linking. Stub them so this UI-only test
// doesn't need the native modules — the media send/receive flows themselves
// have dedicated tests under __tests__/features/media.
jest.mock('@/features/media/normal-media-download', () => ({
  downloadNormalMedia: jest.fn(async () => ({
    bytes: new Uint8Array([1, 2, 3]),
    contentType: 'image/jpeg',
  })),
}));
jest.mock('expo-file-system', () => {
  class FileMock {
    uri: string;
    constructor(_dir: string, name: string) {
      this.uri = `file:///cache/${name}`;
    }
    delete = () => {};
    create = () => {};
    open = () => ({ writeBytes: () => {}, close: () => {} });
  }
  return {
    File: FileMock,
    FileMode: { WriteOnly: 'w', ReadOnly: 'r' },
    Paths: { cache: '/cache' },
  };
});
jest.mock('expo-image', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const RN = require('react-native');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const ReactMod = require('react');
  return {
    Image: (props: { testID?: string; accessibilityLabel?: string }) =>
      ReactMod.createElement(RN.View, {
        testID: props.testID,
        accessibilityLabel: props.accessibilityLabel,
      }),
  };
});
jest.mock('expo-linking', () => ({ openURL: jest.fn() }));

// Provide a stable conversations list so peer resolution finds `bob` as the peer
// (the room is a 2-participant 1:1 with `alice` = current user).
const MOCK_ROOMS = [
  {
    conversation_id: 'r_normal_e2ee',
    type: 'normal',
    participant_user_ids: ['alice', 'bob'],
    unread_count: 0,
  },
];
// 테스트가 "목록이 이 방을 아직 모른다" 상태를 만들 수 있게 mutable 로 둔다.
const mockRoomsRef: { list: typeof MOCK_ROOMS } = { list: MOCK_ROOMS };

// 스레드는 상대(peer)를 이 목록에서 찾는다. 캐시 폴백이 포함된 `useConversationList`
// 를 쓰므로(오프라인에서도 상대를 찾아야 한다) 그쪽을 mock 한다.
jest.mock('@/api/hooks/useConversations', () => ({
  useConversations: () => ({ data: mockRoomsRef.list }),
  useCachedConversations: () => ({ data: mockRoomsRef.list }),
  useConversationList: () => ({
    list: mockRoomsRef.list,
    offline: false,
    loading: false,
    isError: false,
    refetch: async () => {},
  }),
}));

// 비밀채팅 바로가기 훅 — 방을 확보하느라 서버 mutation(useQueryClient)을 쓰므로, 그대로
// 두면 이 파일이 QueryClientProvider 를 끌고 와야 한다. 위 데이터 훅들과 같은 규율로
// mock 한다(이 스레드 테스트의 관심사는 바로가기가 아니다).
jest.mock('@/features/chats/use-secret-shortcut', () => ({
  useSecretShortcut: () => ({
    open: jest.fn(),
    buildCardBody: async () => null,
    pending: false,
  }),
}));

// Import AFTER the mock so the component picks up the mocked hook.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { NormalE2eeChatThread } = require('@/features/chats/components/normal-chat-thread-e2ee') as {
  NormalE2eeChatThread: (props: {
    conversationId: string;
    peer?: string;
    focused?: boolean;
  }) => ReactElement;
};

function message(over: Partial<NormalMessage>): NormalMessage {
  return {
    messageId: 'm-1',
    senderId: 'alice',
    senderLabel: 'Alice',
    bodyText: 'hi',
    timestamp: Date.UTC(2026, 5, 24, 10, 30),
    status: 'sent',
    ...over,
  };
}

const ROOM = 'r_normal_e2ee';

beforeEach(() => {
  mockHookState.messages = [];
  mockHookState.sendMessage.mockClear();
  mockHookState.sendMediaMessage.mockClear();
  mockHookState.retryMessage.mockClear();
  mockHookState.markRead.mockClear();
  mockHookState.sendReady = true;
  useShareIntakeStore.getState().reset();
  mockMediaSendState.uploading = false;
  mockMediaSendState.sendMedia.mockReset().mockResolvedValue(null);
  mockPickNormalImage.mockReset().mockResolvedValue(null);
  mockPickNormalVideoRef.mockReset().mockResolvedValue(null);
  mockLargeVideoState.progress = null;
  mockLargeVideoState.prepareLargeVideo.mockClear();
  mockTtlSchedule.scheduleTtlDelete.mockClear();
  mockTtlSchedule.startTtlForMessage.mockClear();
  mockTtlSchedule.pendingTtlMessageIds.mockReset();
  mockTtlSchedule.pendingTtlMessageIds.mockReturnValue([]);
  mockSignalStoreDeleteMessage.mockClear();
  mockFindEditRowIds.mockReset().mockResolvedValue([]);
  mockStoreRows.clear();
  mockPostSignalMutate.mockClear();
  mockDisappearOnSend.mockClear();
  mockRemainingSec.clear();
  mockPolicy.disappearAfterSec = 0;
  mockPolicy.tapToRevealEnabled = false;
  mockPolicy.screenLockRequired = false;
  mockPlaySendSound.mockClear();
  mockMediaSendState.beginPreflight.mockClear();
  mockUnread.of = () => 0;
  mockPeer.relation = 'unknown';
  mockPeer.capable = false;
  mockPeerPrivacy.isPrivate = null;
  mockPeerPrivacy.calls = [];
  Object.values(mockRelationActions).forEach((fn) => fn.mockReset());
  useBlockedUsersStore.getState().reset();
  useAuthStore.setState({ username: 'alice', nickname: 'Alice' });
});

afterEach(() => {
  cleanup();
});

describe('NormalE2eeChatThread — 공유 받은 사진', () => {
  const media = {
    mediaBody: {
      originalSize: 1,
      contentType: 'image/jpeg',
      attachmentId: 'srv-att-share',
      digest: new Uint8Array(32).fill(1),
      mediaKey: new Uint8Array(32).fill(2),
      mediaNonce: new Uint8Array(12).fill(3),
    },
    ciphertextSize: 17,
    messageId: new Uint8Array(16).fill(5),
  };

  function requestShare(roomId: string, kind: ShareRoomKind = SHARE_ROOM_KIND.direct): void {
    const store = useShareIntakeStore.getState();
    store.offer([
      {
        id: 'batch-1',
        createdAt: 1,
        skipped: 0,
        photos: [
          {
            uri: 'file:///inbox/batch-1/0.jpg',
            fileName: '0.jpg',
            mimeType: 'image/jpeg',
            fileSize: 3,
            width: 1,
            height: 1,
          },
        ],
      },
    ]);
    store.choose({ batchId: 'batch-1', roomId, kind });
  }

  beforeEach(() => {
    mockPeer.relation = 'friend';
    mockPeer.capable = true;
    mockMediaSendState.sendMedia.mockResolvedValue(media);
  });

  it('고른 방이 이 방이고 보이면 첨부와 같은 길로 보낸다', async () => {
    requestShare(ROOM);
    await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await waitFor(() => expect(mockHookState.sendMediaMessage).toHaveBeenCalledTimes(1));
    expect(mockMediaSendState.sendMedia.mock.calls[0]?.[0]).toMatchObject({
      uri: 'file:///inbox/batch-1/0.jpg',
    });
    await waitFor(() => expect(useShareIntakeStore.getState().batch).toBeNull());
  });

  it('다른 화면이 위에 있으면 기다린다', async () => {
    requestShare(ROOM);
    await render(<NormalE2eeChatThread conversationId={ROOM} focused={false} />);
    await act(async () => undefined);
    expect(mockMediaSendState.sendMedia).not.toHaveBeenCalled();
    expect(useShareIntakeStore.getState().claimed).toBe(false);
  });

  it('암호 세션이 준비되기 전에는 기다린다', async () => {
    mockHookState.sendReady = false;
    requestShare(ROOM);
    await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await act(async () => undefined);
    expect(mockMediaSendState.sendMedia).not.toHaveBeenCalled();
    expect(useShareIntakeStore.getState().claimed).toBe(false);
  });

  it('입력창이 잠긴 상대면 이유를 알리고 보내지 않는다', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    mockPeer.relation = 'blocked';
    requestShare(ROOM);
    await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
    expect(alert.mock.calls[0]?.[1]).toBe("You can't message people you've blocked.");
    expect(mockMediaSendState.sendMedia).not.toHaveBeenCalled();
    await waitFor(() => expect(useShareIntakeStore.getState().batch).toBeNull());
    alert.mockRestore();
  });

  it('관계 목록이 오기 전에는 보내지 않는다', async () => {
    mockPeer.relation = 'unknown';
    requestShare(ROOM);
    await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await act(async () => undefined);
    expect(mockMediaSendState.sendMedia).not.toHaveBeenCalled();
    expect(useShareIntakeStore.getState().claimed).toBe(false);
  });

  it('단톡 요청은 서버 목록을 기다리는 1:1 화면이 가져가지 못한다', async () => {
    requestShare(ROOM, SHARE_ROOM_KIND.group);
    await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await act(async () => undefined);
    expect(mockMediaSendState.sendMedia).not.toHaveBeenCalled();
    expect(useShareIntakeStore.getState().claimed).toBe(false);
  });
});

describe('NormalE2eeChatThread — rendering', () => {
  it('renders each message from the pipeline hook', async () => {
    mockHookState.messages = [
      message({ messageId: 'm-1', senderId: 'alice', bodyText: 'hello from me' }),
      message({
        messageId: 'm-2',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: 'hi from peer',
      }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    expect(view.queryByText('hello from me')).not.toBeNull();
    expect(view.queryByText('hi from peer')).not.toBeNull();
    // Peer messages show the sender label; my own do not.
    expect(view.queryByText('Bob')).not.toBeNull();
    expect(view.queryByText('Alice')).toBeNull();
  });

  it('runs the pipeline hook `markRead` on mount (idempotent read-marker)', async () => {
    mockHookState.messages = [message({ messageId: 'm-2', senderId: 'bob', bodyText: 'ping' })];
    await render(<NormalE2eeChatThread conversationId={ROOM} />);
    expect(mockHookState.markRead).toHaveBeenCalled();
  });
});

describe('NormalE2eeChatThread — 키보드 (가려진 메시지 탭)', () => {
  // 2026-09-29: 키보드가 열린 채 가림 아이콘을 탭하면 첫 탭이 키보드만 내리고 공개되지 않아
  // 두 번 눌러야 했다. 목록은 'handled' 여야 눌리는 것이 바로 동작한다(빈 배경은 여전히 내린다).
  it('메시지 목록은 keyboardShouldPersistTaps="handled" 다', async () => {
    mockHookState.messages = [message({ messageId: 'm-1', senderId: 'bob', bodyText: 'hi' })];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    // 호스트 트리에서 스크롤 뷰(keyboardShouldPersistTaps 를 가진 노드)를 찾는다.
    const found: unknown[] = [];
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!node || typeof node !== 'object') return;
      const typed = node as { props?: Record<string, unknown>; children?: unknown };
      if (typed.props?.keyboardShouldPersistTaps !== undefined) {
        found.push(typed.props.keyboardShouldPersistTaps);
      }
      walk(typed.children);
    };
    walk(view.toJSON());
    expect(found).toContain('handled');
  });
});

describe('NormalE2eeChatThread — send', () => {
  it('clears the input and calls sendMessage on send press', async () => {
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    const input = view.getByTestId('normal-e2ee-input');
    const send = view.getByTestId('normal-e2ee-send');

    await act(async () => {
      fireEvent.changeText(input, 'hello world');
    });
    await act(async () => {
      fireEvent.press(send);
    });

    expect(mockHookState.sendMessage).toHaveBeenCalledWith('hello world');
    // Optimistic clear — the pipeline echo is separate.
    expect(input.props.value).toBe('');
  });

  /**
   * 회귀 (2026-10-21 · 에뮬 실측): 앱을 켠 직후 암호 저장소가 아직 열리는 중이면 전송이
   * 저장조차 안 되고 거절된다. 입력창을 먼저 비운 탓에 쓴 글이 그냥 사라졌다.
   */
  it('저장조차 안 되고 거절되면 쓴 글을 입력창에 되돌리고 알린다', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Alert } = require('react-native');
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    mockHookState.sendMessage.mockRejectedValueOnce(new Error('not ready'));
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    const input = view.getByTestId('normal-e2ee-input');

    await act(async () => {
      fireEvent.changeText(input, '켜자마자 보냄');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-e2ee-send'));
    });

    expect(view.getByTestId('normal-e2ee-input').props.value).toBe('켜자마자 보냄');
    expect(alertSpy).toHaveBeenCalledWith('Send failed', expect.any(String));
    alertSpy.mockRestore();
  });

  it('does NOT call sendMessage for a whitespace-only draft', async () => {
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await act(async () => {
      fireEvent.changeText(view.getByTestId('normal-e2ee-input'), '   ');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-e2ee-send'));
    });
    expect(mockHookState.sendMessage).not.toHaveBeenCalled();
  });

  /**
   * 3초펑 stale closure 회귀 방지 — "입력 → ⏱ 선택 → 전송" 순서.
   *
   * handleSend 의 deps 에 `ttlSec` 이 빠져 있던 동안, 이 순서로 보내면 ttlSec=0
   * 이던 시점의 클로저가 그대로 나가 TTL 껍질 없이 전송됐다(버튼은 0 으로 리셋돼
   * 성공한 것처럼 보였다 — 메시지는 영구 잔존). 순서가 반대(⏱ 먼저 → 입력)면
   * inputText 변경이 콜백을 다시 만들어 버그가 숨는다. 반드시 이 순서로 고정한다.
   */
  it('입력을 끝낸 뒤 ⏱ 를 골라 보내도 TTL 껍질이 씌워진다 (stale closure 회귀 방지)', async () => {
    const { encodeTtlBodyText } = require('@/features/chats/normal-ttl-body-codec') as {
      encodeTtlBodyText: (sec: number, body: string) => string;
    };
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);

    // 1) 입력 먼저 — 이 시점의 handleSend 클로저는 ttlSec=0 을 물고 있다.
    await act(async () => {
      fireEvent.changeText(view.getByTestId('normal-e2ee-input'), 'boom');
    });
    // 2) ⏱ 한 번 → 3초(2026-09-29 목업: 누를 때마다 3 → 10 → 30 → 60 → 끔). 입력은 그대로다.
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-e2ee-timer'));
    });
    // 3) 전송 — deps 가 올바르면 재생성된 클로저가 ttlSec=3 을 본다.
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-e2ee-send'));
    });

    expect(mockHookState.sendMessage).toHaveBeenCalledWith(encodeTtlBodyText(3, 'boom'));
    // 보낸 쪽 카운트도 3초로 시작한다 (sentId 는 mock 이 undefined 를 돌려준다).
    expect(mockTtlSchedule.scheduleTtlDelete).toHaveBeenCalledWith(ROOM, undefined, 3);
  });
});

describe('NormalE2eeChatThread — 보내기 전 보안 확인', () => {
  const RRN = '내 번호 900101-1234567 이야';
  afterEach(() => {
    mockLimeAiOn.value = false;
  });

  it('AI 를 켠 방에서 주민등록번호를 보내면 카드로 묻고, [그대로 보내기] 로 보낸다', async () => {
    mockLimeAiOn.value = true;
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await act(async () => {
      fireEvent.changeText(view.getByTestId('normal-e2ee-input'), RRN);
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-e2ee-send'));
    });
    expect(view.getByTestId('policy-send-sheet')).toBeTruthy();
    expect(mockHookState.sendMessage).not.toHaveBeenCalled();
    expect(mockPlaySendSound).not.toHaveBeenCalled();
    expect(view.getByTestId('normal-e2ee-input').props.value).toBe(RRN);

    await act(async () => {
      fireEvent.press(view.getByTestId('policy-send-anyway'));
    });
    expect(mockHookState.sendMessage).toHaveBeenCalledWith(RRN);
    expect(mockPlaySendSound).toHaveBeenCalledTimes(1);
    expect(view.getByTestId('normal-e2ee-input').props.value).toBe('');
  });

  it('AI 를 끈 방은 검사하지 않고 바로 보낸다', async () => {
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await act(async () => {
      fireEvent.changeText(view.getByTestId('normal-e2ee-input'), RRN);
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-e2ee-send'));
    });
    expect(view.queryByTestId('policy-send-sheet')).toBeNull();
    expect(mockHookState.sendMessage).toHaveBeenCalledWith(RRN);
  });
});

describe('NormalE2eeChatThread — 보안 알림은 라임이가 전한다', () => {
  const RRN = '내 번호 900101-1234567 이야';
  const SAT6 = new Date(2026, 11, 5, 18, 0).getTime();
  const calendar: Suggestion = {
    id: `${ROOM}:1:calendar:${SAT6}`,
    roomId: ROOM,
    messageId: 'd',
    kind: 'calendar',
    status: 'pending',
    planKey: `${ROOM}:1`,
    createdAt: 1,
    startAt: SAT6,
    endAt: SAT6 + 3_600_000,
    place: '을지로 3가',
    missing: [],
    meridiemGuessed: false,
  };
  /** 라임이 무대는 80ms 마다 그린다 — 경계에서 한 칸 넘게 지난 뒤에 본다. */
  const TICK = 200;
  let haptic: jest.SpyInstance;
  let saveStatus: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    mockLimeAiOn.value = true;
    useLanguageStore.setState({ language: 'ko' });
    useAssistantSettingsStore.setState({ visibility: 'always', hydrated: true });
    useAssistantStore.getState().clearAll();
    usePolicySessionStore.getState().reset();
    // 방 초안은 남는다 — 앞 시험이 쓰던 글로 시작하지 않게.
    useChatDraftStore.getState().clearAll();
    haptic = jest.spyOn(haptics, 'hapticWarning').mockImplementation(() => undefined);
    // 제안 상태는 저장소에만(분석 DB 없이).
    saveStatus = jest
      .spyOn(assistantService, 'setSuggestionStatus')
      .mockImplementation(async (roomId, id, status) => {
        useAssistantStore.getState().setStatus(roomId, id, status);
      });
  });

  afterEach(() => {
    mockLimeAiOn.value = false;
    haptic.mockRestore();
    saveStatus.mockRestore();
    useAssistantStore.getState().clearAll();
    useAssistantSettingsStore.setState({ visibility: 'always' });
    useLanguageStore.setState({ language: 'en' });
    jest.useRealTimers();
  });

  /** 한 act 안의 타이머는 다 돈 뒤에 그려진다 — 입력 멈춤과 라임이 시계는 따로 굴린다. */
  async function advance(ms: number) {
    await act(async () => {
      jest.advanceTimersByTime(ms);
    });
  }

  async function stageLayout(view: RenderResult) {
    await fireEvent(view.getByTestId('companion-stage'), 'layout', {
      nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 600 } },
    });
  }

  async function open() {
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await act(async () => {});
    await stageLayout(view);
    return view;
  }

  async function type(view: RenderResult, text: string) {
    await fireEvent.changeText(view.getByTestId('normal-e2ee-input'), text);
  }

  async function press(view: RenderResult, testID: string) {
    await fireEvent.press(view.getByTestId(testID));
  }

  /** 초안을 쓰고 입력이 멈춘다 — 진동 · 알림. */
  async function typeAndPause(view: RenderResult, text: string) {
    await type(view, text);
    await advance(POLICY_PAUSE_MS);
  }

  /** inverted 라 paddingTop 이 화면 맨 아래 — 라임이 줄. */
  function listBottom(view: RenderResult): number {
    const style = RNStyleSheet.flatten(
      view.getByTestId('normal-e2ee-list').props.contentContainerStyle,
    ) as { paddingTop?: number; paddingVertical?: number };
    return style.paddingTop ?? style.paddingVertical ?? 0;
  }

  /** 말풍선이 라임이 줄 안에 있는가 — 아래 + 높이(위아래 여백 + 한 줄). */
  function expectSayInRow(view: RenderResult) {
    const say = view.getByTestId('companion-policy-say');
    const wrap = RNStyleSheet.flatten(say.props.style) as { bottom: number; maxWidth: number };
    const bubble = RNStyleSheet.flatten(
      view.getByTestId('companion-policy-say-bubble').props.style,
    ) as { paddingVertical: number };
    const first = within(say).getAllByText(/./)[0];
    const text = RNStyleSheet.flatten(first.props.style) as {
      lineHeight: number;
      fontSize: number;
    };
    expect(text.fontSize).toBe(13);
    expect(text.lineHeight).toBe(17);
    expect(wrap.bottom).toBeGreaterThanOrEqual(0);
    // 큰 글씨 설정이면 줄 높이도 배율만큼 커진다 — 상한까지 키워도 라임이 줄 안.
    const scale = first.props.maxFontSizeMultiplier as number;
    expect(scale).toBeGreaterThanOrEqual(1);
    expect(wrap.bottom + bubble.paddingVertical * 2 + text.lineHeight * scale).toBeLessThanOrEqual(
      LIME_ROW + 1e-9,
    );
    expect(wrap.maxWidth).toBeGreaterThan(0);
  }

  it('입력이 멈추면 진동과 함께 “!” 하며 뛰고, 착지하면 라임이 줄 안에서 한 줄로 말한다 — 목록은 그대로', async () => {
    const view = await open();
    const bottom = listBottom(view);
    expect(bottom).toBeCloseTo(LIME_ROW);
    await type(view, RRN);
    expect(view.queryByTestId('companion-policy-bang')).toBeNull();
    await advance(POLICY_PAUSE_MS);

    expect(haptic).toHaveBeenCalledTimes(1);
    expect(view.getByTestId('companion-policy-bang')).toBeTruthy();
    expect(view.getByTestId('companion-lime-hop')).toBeTruthy();
    expect(view.queryByTestId('companion-policy-say')).toBeNull();
    // 입력창 아래 한 줄은 없다.
    expect(view.queryByTestId('policy-hint-line')).toBeNull();
    expect(view.queryByText(/형식이 들어 있어요/)).toBeNull();
    expect(listBottom(view)).toBe(bottom);

    await advance(POLICY_SAY_AT_MS + TICK);
    expect(view.queryByTestId('companion-policy-bang')).toBeNull();
    expect(view.queryByTestId('companion-lime-hop')).toBeNull();
    const say = view.getByTestId('companion-policy-say');
    expect(say).toHaveTextContent('주민등록번호가 들어 있어요');
    expect(say.props.accessibilityLiveRegion).toBe('polite');
    expect(say.props.accessibilityLabel).toBe('「주민등록번호」 형식이 들어 있어요.');
    expectSayInRow(view);
    expect(listBottom(view)).toBe(bottom);
  });

  it('약 4초 뒤 작은 “!” 로 접히고, 누르면(라임이를 눌러도) 다시 4초 말한다', async () => {
    const view = await open();
    const bottom = listBottom(view);
    await typeAndPause(view, RRN);
    await advance(POLICY_SAY_AT_MS + TICK);
    expect(view.getByTestId('companion-policy-say')).toBeTruthy();

    await advance(POLICY_SAY_MS - 2 * TICK);
    expect(view.getByTestId('companion-policy-say')).toBeTruthy();
    await advance(2 * TICK + POLICY_FOLD_MS + TICK);
    expect(view.queryByTestId('companion-policy-say')).toBeNull();
    const mini = view.getByTestId('companion-policy-mini');
    expect(mini.props.accessibilityRole).toBe('button');
    expect(mini.props.accessibilityLabel).toBe('보안 알림 다시 보기');
    expect(listBottom(view)).toBe(bottom);
    // 초안이 남아 있는 동안 그대로다.
    await advance(30_000);
    expect(view.getByTestId('companion-policy-mini')).toBeTruthy();

    await press(view, 'companion-policy-mini');
    expect(view.getByTestId('companion-policy-say')).toHaveTextContent(
      '주민등록번호가 들어 있어요',
    );
    expect(view.queryByTestId('companion-lime-hop')).toBeNull();
    expect(view.queryByTestId('companion-policy-mini')).toBeNull();
    await advance(POLICY_SAY_MS + POLICY_FOLD_MS + TICK);
    expect(view.queryByTestId('companion-policy-say')).toBeNull();
    expect(view.getByTestId('companion-policy-mini')).toBeTruthy();

    const lime = view.getByTestId('companion-lime');
    expect(lime.props.accessibilityLabel).toBe('보안 알림 다시 보기');
    await fireEvent.press(lime);
    expect(view.getByTestId('companion-policy-say')).toBeTruthy();
    // 진동은 처음 한 번뿐.
    expect(haptic).toHaveBeenCalledTimes(1);
  });

  it('초안을 지우면 걷힌다 — 라임이는 다시 제보 단추', async () => {
    const view = await open();
    await typeAndPause(view, RRN);
    await advance(POLICY_SAY_AT_MS + TICK);
    expect(view.getByTestId('companion-policy-say')).toBeTruthy();
    await type(view, '');
    await advance(TICK);
    expect(view.queryByTestId('companion-policy-say')).toBeNull();
    expect(view.queryByTestId('companion-policy-mini')).toBeNull();
    expect(view.getByTestId('companion-lime').props.accessibilityLabel).toBe('라임이에게 제보하기');
  });

  it('보내면 걷힌다 — SEND 확인 창은 그대로고 두 번째 진동은 없다', async () => {
    const view = await open();
    await typeAndPause(view, RRN);
    await advance(POLICY_SAY_AT_MS + POLICY_SAY_MS + POLICY_FOLD_MS + TICK);
    expect(view.getByTestId('companion-policy-mini')).toBeTruthy();

    await press(view, 'normal-e2ee-send');
    expect(view.getByTestId('policy-send-sheet')).toBeTruthy();
    expect(view.getByText(/「주민등록번호」 형식이 들어 있어요\./)).toBeTruthy();
    expect(haptic).toHaveBeenCalledTimes(1);
    await press(view, 'policy-send-anyway');
    expect(mockHookState.sendMessage).toHaveBeenCalledWith(RRN);
    expect(view.getByTestId('normal-e2ee-input').props.value).toBe('');
    await advance(TICK);
    expect(view.queryByTestId('companion-policy-mini')).toBeNull();
    expect(view.queryByTestId('companion-policy-say')).toBeNull();
    expect(haptic).toHaveBeenCalledTimes(1);
  });

  it('걸린 것이 없는 글은 라임이가 아무 말도 하지 않는다', async () => {
    const view = await open();
    await typeAndPause(view, '이번 주말에 성수 카페 가자');
    await advance(2_000);
    expect(haptic).not.toHaveBeenCalled();
    expect(view.queryByTestId('companion-policy-bang')).toBeNull();
    expect(view.queryByTestId('companion-policy-say')).toBeNull();
    expect(view.queryByTestId('companion-policy-mini')).toBeNull();
  });

  it('일정 제안이 말하는 중이면 접어 둔다 — 답하지 않고 작은 “!” 로 남긴다', async () => {
    const view = await open();
    await act(async () => {
      useAssistantStore.getState().add(calendar);
    });
    await advance(ALERT_MS + TICK);
    expect(view.getByTestId('lime-say')).toBeTruthy();

    await typeAndPause(view, RRN);
    expect(view.queryByTestId('lime-say')).toBeNull();
    expect(view.getByTestId('companion-bang-mini')).toBeTruthy();
    expect(view.getByTestId('companion-policy-bang')).toBeTruthy();
    expect(useAssistantStore.getState().byRoom[ROOM]?.[0]?.status).toBe('shown');

    await advance(POLICY_SAY_AT_MS + TICK);
    expect(view.getByTestId('companion-policy-say')).toBeTruthy();
    // 일정 제안은 그대로 남아 있다 — 눌러 열 수 있다.
    await press(view, 'companion-bang-mini');
    expect(view.getByTestId('lime-card-calendar')).toBeTruthy();
    expect(useAssistantStore.getState().byRoom[ROOM]?.[0]?.status).toBe('shown');
  });

  it('일정 제안 카드가 열려 있으면 진동 + 작은 “!” 만, 카드를 닫은 뒤에 말한다', async () => {
    const view = await open();
    await act(async () => {
      useAssistantStore.getState().add(calendar);
    });
    await advance(ALERT_MS + TICK);
    await press(view, 'lime-say-bubble');
    expect(view.getByTestId('lime-card-calendar')).toBeTruthy();

    await typeAndPause(view, RRN);
    await advance(POLICY_SAY_AT_MS + TICK);
    expect(haptic).toHaveBeenCalledTimes(1);
    expect(view.getByTestId('lime-card-calendar')).toBeTruthy();
    expect(view.getByTestId('companion-policy-mini')).toBeTruthy();
    expect(view.queryByTestId('companion-policy-bang')).toBeNull();
    expect(view.queryByTestId('companion-lime-hop')).toBeNull();
    expect(view.queryByTestId('companion-policy-say')).toBeNull();

    await press(view, 'lime-card-secondary');
    await advance(TICK);
    expect(view.queryByTestId('lime-card-calendar')).toBeNull();
    expect(view.getByTestId('companion-policy-say')).toHaveTextContent(
      '주민등록번호가 들어 있어요',
    );
  });

  it('동작 줄이기면 뛰지 않고 바로 말한다', async () => {
    // RN 모의는 이미 jest.fn 이다 — 되돌릴 때 원래 답(false)으로.
    const reduce = AccessibilityInfo.isReduceMotionEnabled as jest.Mock;
    reduce.mockImplementation(() => Promise.resolve(true));
    try {
      const view = await open();
      await act(async () => {});
      await typeAndPause(view, RRN);
      expect(haptic).toHaveBeenCalledTimes(1);
      expect(view.queryByTestId('companion-lime-hop')).toBeNull();
      expect(view.queryByTestId('companion-policy-bang')).toBeNull();
      expect(view.getByTestId('companion-policy-say')).toHaveTextContent(
        '주민등록번호가 들어 있어요',
      );
      expectSayInRow(view);
      await advance(POLICY_SAY_MS + TICK);
      expect(view.queryByTestId('companion-policy-say')).toBeNull();
      expect(view.getByTestId('companion-policy-mini')).toBeTruthy();
    } finally {
      reduce.mockImplementation(() => Promise.resolve(false));
    }
  });

  it('‘알릴 때만’ 이어도 라임이가 나와 알리고, 초안을 지우면 다시 숨는다', async () => {
    useAssistantSettingsStore.setState({ visibility: 'alerts' });
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await act(async () => {});
    expect(view.queryByTestId('companion-stage')).toBeNull();

    await typeAndPause(view, RRN);
    expect(view.getByTestId('companion-stage')).toBeTruthy();
    await stageLayout(view);
    expect(view.getByTestId('companion-lime')).toBeTruthy();
    expect(view.getByTestId('companion-policy-bang')).toBeTruthy();
    // 라임이 줄만큼 비워 둔다 — 라임이와 말풍선이 대화를 가리지 않게.
    expect(listBottom(view)).toBeCloseTo(LIME_ROW);
    await advance(POLICY_SAY_AT_MS + TICK);
    expectSayInRow(view);

    await type(view, '');
    await advance(TICK);
    expect(view.queryByTestId('companion-stage')).toBeNull();
  });

  /** 목록을 옮긴다(inverted 라 0 이 맨 아래). `end` 면 끝 이벤트로 — 쓰로틀에 걸린 마지막 위치가 여기로 온다. */
  async function scrollList(view: RenderResult, y: number, end = false) {
    const list = view.getByTestId('normal-e2ee-list');
    const nativeEvent = {
      contentOffset: { x: 0, y },
      contentSize: { width: 390, height: 2_000 },
      layoutMeasurement: { width: 390, height: 600 },
    };
    await act(async () => {
      if (end) fireEvent(list, 'momentumScrollEnd', { nativeEvent });
      else fireEvent.scroll(list, { nativeEvent });
    });
  }

  it('목록을 올려 보는 중이면 진동 + 작은 “!” 만 — 맨 아래로 돌아오면 그때 4초 말한다', async () => {
    const view = await open();
    await scrollList(view, 400);
    await typeAndPause(view, RRN);
    expect(haptic).toHaveBeenCalledTimes(1);
    expect(view.getByTestId('companion-policy-mini')).toBeTruthy();
    expect(view.queryByTestId('companion-policy-bang')).toBeNull();
    expect(view.queryByTestId('companion-lime-hop')).toBeNull();
    expect(view.queryByTestId('companion-policy-say')).toBeNull();
    await advance(POLICY_SAY_AT_MS + POLICY_SAY_MS + TICK);
    expect(view.queryByTestId('companion-policy-say')).toBeNull();

    await scrollList(view, 0, true);
    expect(view.getByTestId('companion-policy-say')).toHaveTextContent(
      '주민등록번호가 들어 있어요',
    );
    expect(view.queryByTestId('companion-lime-hop')).toBeNull();
    expectSayInRow(view);
    await advance(POLICY_SAY_MS + POLICY_FOLD_MS + TICK);
    expect(view.queryByTestId('companion-policy-say')).toBeNull();
    expect(view.getByTestId('companion-policy-mini')).toBeTruthy();
    expect(haptic).toHaveBeenCalledTimes(1);
  });

  it('올려 보는 중 작은 “!” 를 누르면 맨 아래로 내린 뒤 말한다', async () => {
    const toLatest = jest.spyOn(FlatList.prototype, 'scrollToOffset').mockImplementation(() => {});
    try {
      const view = await open();
      await scrollList(view, 400);
      await typeAndPause(view, RRN);
      await advance(POLICY_SAY_AT_MS + TICK);
      expect(view.queryByTestId('companion-policy-say')).toBeNull();

      await press(view, 'companion-policy-mini');
      expect(toLatest).toHaveBeenCalledWith({ offset: 0, animated: true });
      expect(view.queryByTestId('companion-policy-say')).toBeNull();
      await advance(POLICY_SCROLL_MS + TICK);
      expect(view.getByTestId('companion-policy-say')).toHaveTextContent(
        '주민등록번호가 들어 있어요',
      );
      expect(haptic).toHaveBeenCalledTimes(1);
    } finally {
      toLatest.mockRestore();
    }
  });

  it('맨 아래 몇 dp 안으로 돌아와 쓰면 그대로 “!” 하며 뛰고 말한다', async () => {
    const view = await open();
    await scrollList(view, 400);
    await scrollList(view, 3, true);
    await typeAndPause(view, RRN);
    expect(haptic).toHaveBeenCalledTimes(1);
    expect(view.getByTestId('companion-policy-bang')).toBeTruthy();
    expect(view.getByTestId('companion-lime-hop')).toBeTruthy();
    await advance(POLICY_SAY_AT_MS + TICK);
    expect(view.getByTestId('companion-policy-say')).toBeTruthy();
  });
});

describe('NormalE2eeChatThread — attach', () => {
  /**
   * '+' 는 이제 첨부 시트를 연다 — 사진은 그 안의 한 항목이다. 예전엔 '+' 가 곧바로
   * 이미지 피커였고, 이 두 단계가 카톡식 첨부 메뉴(사진·동영상·문서·연락처·친구 공유)를
   * 넣으면서 갈라졌다.
   */
  async function tapAttachPhoto(
    view: ReturnType<typeof render> extends Promise<infer R> ? R : never,
  ) {
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-e2ee-attach'));
    });
    // ⚠️ 시트가 **열려 있는 동안** onDismiss 를 집어 둔다. 닫히면 `Modal` 이 자식을
    // 안 그려서 테스트 트리에서 사라진다.
    const dismissSheet = view.getByTestId('attach-sheet-modal').props.onDismiss as () => void;
    await act(async () => {
      fireEvent.press(view.getByText('Photos'));
    });
    // iOS 는 시트가 완전히 닫힌 뒤에 피커를 연다(`useSheetActionLaunch`) — 닫는 즉시
    // 띄우면 iOS 가 present 요청을 조용히 버려서 피커가 안 뜬다. 테스트에는 네이티브
    // 해제가 없으니 그 시점을 직접 만든다.
    await act(async () => {
      dismissSheet();
    });
  }

  it('renders the attach button by default (idle · not uploading)', async () => {
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    expect(view.getByTestId('normal-e2ee-attach')).toBeTruthy();
    // Spinner is only shown while uploading.
    expect(view.queryByTestId('normal-e2ee-attach-spinner')).toBeNull();
  });

  it('user-cancelled picker does NOT call sendMediaMessage', async () => {
    mockPickNormalImage.mockResolvedValueOnce(null);
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await tapAttachPhoto(view);
    expect(mockPickNormalImage).toHaveBeenCalled();
    expect(mockMediaSendState.sendMedia).not.toHaveBeenCalled();
    expect(mockHookState.sendMediaMessage).not.toHaveBeenCalled();
  });

  it('successful pick + upload → sendMediaMessage with the returned MediaBody', async () => {
    const picked = {
      bytes: new Uint8Array([1, 2, 3, 4]),
      contentType: 'image/jpeg',
      originalSize: 4,
    };
    const mediaBody = {
      contentType: 'image/jpeg',
      originalSize: 4,
      attachmentId: 'srv-att-Z',
      digest: new Uint8Array(32).fill(1),
      mediaKey: new Uint8Array(32).fill(2),
      mediaNonce: new Uint8Array(12).fill(3),
    };
    mockPickNormalImage.mockResolvedValueOnce(picked);
    mockMediaSendState.sendMedia.mockResolvedValueOnce({
      mediaBody,
      ciphertextSize: 20,
      messageId: new Uint8Array(16).fill(9),
    });

    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await tapAttachPhoto(view);

    expect(mockMediaSendState.sendMedia).toHaveBeenCalledWith(picked);
    expect(mockHookState.sendMediaMessage).toHaveBeenCalledTimes(1);
    const arg = mockHookState.sendMediaMessage.mock.calls[0][0] as {
      mediaBody: unknown;
      messageId: Uint8Array;
    };
    expect(arg.mediaBody).toBe(mediaBody);
    // The thread generates the 16B messageId locally · thread it through both
    // the media seal (already done at hook layer) and the outer envelope.
    expect(arg.messageId).toBeInstanceOf(Uint8Array);
    expect(arg.messageId.length).toBe(16);
  });

  it('several photos go out one by one with one album tag', async () => {
    const photo = (n: number) => ({
      bytes: new Uint8Array([n]),
      contentType: 'image/jpeg',
      originalSize: 1,
    });
    const mediaBody = {
      contentType: 'image/jpeg',
      originalSize: 1,
      attachmentId: 'srv-att-A',
      digest: new Uint8Array(32).fill(1),
      mediaKey: new Uint8Array(32).fill(2),
      mediaNonce: new Uint8Array(12).fill(3),
    };
    mockPickNormalImage.mockResolvedValueOnce([photo(1), photo(2), photo(3)]);
    mockMediaSendState.sendMedia.mockResolvedValue({
      mediaBody,
      ciphertextSize: 17,
      messageId: new Uint8Array(16).fill(9),
    });

    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await tapAttachPhoto(view);

    expect(mockMediaSendState.sendMedia.mock.calls.map((call) => call[0])).toEqual([
      photo(1),
      photo(2),
      photo(3),
    ]);
    const albums = mockHookState.sendMediaMessage.mock.calls.map(
      (call) => (call[0] as { album?: { id: string; index: number; count: number } }).album,
    );
    expect(albums.map((album) => [album?.index, album?.count])).toEqual([
      [0, 3],
      [1, 3],
      [2, 3],
    ]);
    expect(new Set(albums.map((album) => album?.id)).size).toBe(1);
  });

  it('shows a spinner and disables the button while uploading', async () => {
    mockMediaSendState.uploading = true;
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    expect(view.getByTestId('normal-e2ee-attach-spinner')).toBeTruthy();
  });

  /**
   * attachBusy 배선 — 대용량 동영상 청크 경로가 도는 동안에도 첨부가 잠겨야 한다.
   * `uploading`(인라인 훅) 만 보면 청크 경로(`useNormalLargeVideoSend`)를 몰라서,
   * 몇 분짜리 업로드 중에 + 가 열려 전송이 겹쳤다 (그룹에서 고친 버그의 1:1 잔존).
   */
  it('대용량 동영상 진행 중(largeVideo.progress)에도 첨부 버튼이 잠긴다', async () => {
    mockLargeVideoState.progress = { phase: 'uploading', fraction: 0.4 };
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    // 동영상 진행률은 방 안 "보내는 중" 타일이 보여 준다 — 입력창 위 띠는 띄우지 않는다
    // (2026-10-21 · 같은 % 를 두 번 보여 주던 것을 하나로). 첨부 잠금(스피너)은 그대로다.
    expect(view.queryByTestId('large-video-progress')).toBeNull();
    expect(view.getByTestId('normal-e2ee-attach-spinner')).toBeTruthy();
    // 버튼도 실제로 disabled 다 — 스피너만 보고 안심하면 안 된다.
    const attach = view.getByTestId('normal-e2ee-attach');
    expect(attach.props.accessibilityState?.disabled).toBe(true);
  });

  /**
   * 작은(인라인) 동영상도 원본 파일명을 싣는다 — 그룹에서 고친 버그의 1:1 잔존.
   * 안 실으면 수신측이 MIME 으로 이름을 지어내고, octet-stream 이면 확장자까지 잃는다.
   */
  it('DRM 미지원 동영상도 기존 암호화 미디어 경로로 보낸다', async () => {
    mockMediaSendState.sendMedia.mockResolvedValueOnce({
      mediaBody: { originalSize: 4 },
      messageId: new Uint8Array(16),
      fileName: 'clip_2026.mp4',
    });
    mockPickNormalVideoRef.mockResolvedValueOnce({
      uri: 'file:///video/clip_2026.mp4',
      size: 4, // MEDIA_MAX_SIZE.video 이하 → 인라인 분기
      mime: 'video/mp4',
      name: 'clip_2026.mp4',
    });
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-e2ee-attach'));
    });
    const dismissSheet = view.getByTestId('attach-sheet-modal').props.onDismiss as () => void;
    await act(async () => {
      fireEvent.press(view.getByText('Videos'));
    });
    // iOS 는 시트가 완전히 닫힌 뒤에 피커를 연다(`useSheetActionLaunch`).
    await act(async () => {
      dismissSheet();
    });
    expect(mockPickNormalVideoRef).toHaveBeenCalledTimes(1);
    expect(mockMediaSendState.sendMedia).toHaveBeenCalledWith(
      expect.objectContaining({ fileName: 'clip_2026.mp4', contentType: 'video/mp4' }),
    );
    expect(mockHookState.sendMediaMessage).toHaveBeenCalledWith(
      expect.objectContaining({ filename: 'clip_2026.mp4' }),
    );
  });
});

describe('NormalE2eeChatThread — media render', () => {
  it('routes sentinel-encoded messages to the media bubble', async () => {
    // Build a minimal MediaBody + sentinel-encoded bodyText inline (avoids
    // pulling upload plumbing into a UI test).
    const { encodeMediaBodyText } = require('@/features/chats/normal-media-body-codec') as {
      encodeMediaBodyText: (body: unknown) => string;
    };
    const mediaBody = {
      contentType: 'image/jpeg',
      originalSize: 100,
      attachmentId: 'srv-att-R',
      digest: new Uint8Array(32).fill(1),
      mediaKey: new Uint8Array(32).fill(2),
      mediaNonce: new Uint8Array(12).fill(3),
    };
    const bodyText = encodeMediaBodyText(mediaBody);
    mockHookState.messages = [
      message({
        // hex 32-char messageId · matches the outer envelope's hex form.
        messageId: '00112233445566778899aabbccddeeff',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText,
      }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    // The plain text body should NOT be rendered — the sentinel prefix means
    // this row is media and routes to NormalMediaMessageBubble instead.
    expect(view.queryByText(bodyText)).toBeNull();
    expect(view.getByTestId('normal-media-bubble')).toBeTruthy();
  });
});

describe('NormalE2eeChatThread — 사진 묶음', () => {
  // 위 미디어 스위트와 같은 이유로 require — 이 파일은 코덱을 모듈 맨 위에서 가져오지 않는다.
  const { encodeMediaBodyText } = require('@/features/chats/normal-media-body-codec') as {
    encodeMediaBodyText: (
      body: unknown,
      options: { album: { id: string; index: number; count: number } },
    ) => string;
  };
  const albumBody = {
    contentType: 'image/jpeg',
    originalSize: 100,
    attachmentId: 'srv-att-album',
    digest: new Uint8Array(32).fill(1),
    mediaKey: new Uint8Array(32).fill(2),
    mediaNonce: new Uint8Array(12).fill(3),
  };
  const albumPhoto = (n: number, over: Partial<NormalMessage> = {}) =>
    message({
      messageId: `0011223344556677889900aabbccdd0${n}`,
      senderId: 'bob',
      senderLabel: 'Bob',
      bodyText: encodeMediaBodyText(albumBody, { album: { id: 'al1', index: n, count: 3 } }),
      timestamp: Date.UTC(2026, 5, 24, 10, 30, n),
      ...over,
    });

  it('같은 묶음의 사진은 말풍선 하나 안의 그리드로 그린다', async () => {
    mockHookState.messages = [albumPhoto(0), albumPhoto(1), albumPhoto(2)];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    expect(view.getAllByTestId('media-album-grid')).toHaveLength(1);
    expect(view.getAllByTestId('normal-media-bubble')).toHaveLength(3);
    // 대표 행(가장 최신 장)만 말풍선으로 남는다.
    expect(view.getByTestId(`normal-e2ee-bubble-${albumPhoto(2).messageId}`)).toBeTruthy();
    expect(view.queryByTestId(`normal-e2ee-bubble-${albumPhoto(0).messageId}`)).toBeNull();
  });

  it('칸을 누르면 그 장부터 묶음 뷰어가 열린다(한 장짜리 뷰어가 아니라)', async () => {
    mockHookState.messages = [albumPhoto(0), albumPhoto(1), albumPhoto(2)];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await act(async () => {
      fireEvent.press(view.getAllByTestId('normal-media-bubble')[1]!);
    });
    expect(view.getByTestId('media-album-modal')).toBeTruthy();
    expect(view.queryByTestId('media-preview-modal')).toBeNull();
  });

  it('사진은 말풍선 상자(배경) 없이 올라가고, 글은 상자 안이다', async () => {
    const { StyleSheet } = require('react-native') as typeof import('react-native');
    /** 위로 올라가며 만나는 배경색들(가까운 순). */
    const backgrounds = (node: { parent: unknown; props: { style?: unknown } } | null) => {
      const found: unknown[] = [];
      for (let n = node; n !== null; n = n.parent as typeof node) {
        const bg = (
          StyleSheet.flatten(n.props.style as never) as { backgroundColor?: unknown } | undefined
        )?.backgroundColor;
        if (bg !== undefined) found.push(bg);
      }
      return found;
    };
    mockHookState.messages = [
      albumPhoto(0, { senderId: 'alice' }),
      message({ messageId: 'm-text', senderId: 'alice', bodyText: '글' }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    // 사진을 감싼 첫 상자가 말풍선 — 배경 없음.
    expect(backgrounds(view.getByTestId('normal-media-bubble') as never)[0]).toBe('transparent');
    // 글은 상자 안 — 첫 배경이 말풍선 색이다.
    expect(backgrounds(view.getByText('글') as never)[0]).not.toBe('transparent');
  });

  it('키보드 이모지만 보낸 글은 말풍선 없이 크게 서고, 글이 섞이면 상자 안이다 (2026-11-09)', async () => {
    const { StyleSheet } = require('react-native') as typeof import('react-native');
    const firstBackground = (node: { parent: unknown; props: { style?: unknown } } | null) => {
      for (let n = node; n !== null; n = n.parent as typeof node) {
        const bg = (
          StyleSheet.flatten(n.props.style as never) as { backgroundColor?: unknown } | undefined
        )?.backgroundColor;
        if (bg !== undefined) return bg;
      }
      return undefined;
    };
    mockHookState.messages = [
      message({ messageId: 'm-emoji', senderId: 'alice', bodyText: '😀' }),
      message({ messageId: 'm-mixed', senderId: 'alice', bodyText: '좋아 👍' }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    const emoji = view.getByText('😀');
    expect(firstBackground(emoji as never)).toBe('transparent');
    expect(
      (StyleSheet.flatten(emoji.props.style) as { fontSize?: number }).fontSize,
    ).toBeGreaterThan(30);
    expect(firstBackground(view.getByText('좋아 👍') as never)).not.toBe('transparent');
  });

  it("다른 장에 달린 댓글도 묶음 말풍선의 '댓글 N' 에 모인다 (2026-10-31)", async () => {
    const oldest = albumPhoto(0);
    mockHookState.messages = [
      oldest,
      albumPhoto(1),
      albumPhoto(2),
      message({
        messageId: 'c-old',
        senderId: 'alice',
        bodyText: encodeCommentBodyText(oldest, '사진', '첫 장 좋다'),
        timestamp: Date.UTC(2026, 5, 24, 10, 31),
      }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    const chip = view.getByTestId(`normal-e2ee-comments-${albumPhoto(2).messageId}`);
    expect(within(chip).getByText('💬 1')).toBeTruthy();
    await act(async () => {
      fireEvent.press(chip);
    });
    expect(within(view.getByTestId('comment-c-old')).getByText('첫 장 좋다')).toBeTruthy();
  });

  it('내 묶음에서 실패한 장은 그 칸에서 따로 다시 보낸다', async () => {
    mockHookState.messages = [
      albumPhoto(0, { senderId: 'alice' }),
      albumPhoto(1, { senderId: 'alice', status: 'failed' }),
      albumPhoto(2, { senderId: 'alice' }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    const failedId = albumPhoto(1).messageId;
    await act(async () => {
      fireEvent.press(view.getByTestId(`media-album-retry-${failedId}`));
    });
    expect(mockHookState.retryMessage).toHaveBeenCalledWith(failedId);
  });
});

describe('NormalE2eeChatThread — retry', () => {
  it('invokes retryMessage(messageId) when the retry chip on a failed bubble is pressed', async () => {
    mockHookState.messages = [
      message({ messageId: 'm-fail', senderId: 'alice', status: 'failed', bodyText: 'oops' }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    const retry = view.getByTestId('normal-e2ee-retry-m-fail');
    await act(async () => {
      fireEvent.press(retry);
    });
    expect(mockHookState.retryMessage).toHaveBeenCalledWith('m-fail');
  });

  it('does NOT render a retry chip on a non-failed bubble', async () => {
    mockHookState.messages = [
      message({ messageId: 'm-ok', senderId: 'alice', status: 'sent', bodyText: 'ok' }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    expect(view.queryByTestId('normal-e2ee-retry-m-ok')).toBeNull();
  });
});

/**
 * 보내기 효과음 (2026-10-30) — 사용자가 보낸 그 순간 한 번(서버 응답을 기다리지 않는다). 빈 글 ·
 * 고르기 취소 · 실패한 메시지 재시도 · 받은 메시지에는 울리지 않는다.
 */
describe('NormalE2eeChatThread — 보내기 소리', () => {
  async function openAttachItem(
    view: ReturnType<typeof render> extends Promise<infer R> ? R : never,
    label: string,
  ) {
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-e2ee-attach'));
    });
    const dismissSheet = view.getByTestId('attach-sheet-modal').props.onDismiss as () => void;
    await act(async () => {
      fireEvent.press(view.getByText(label));
    });
    // iOS 는 시트가 완전히 닫힌 뒤에 피커를 연다(`useSheetActionLaunch`).
    await act(async () => {
      dismissSheet();
    });
  }

  it('글을 보내면 누른 그 순간 한 번 울린다 — 서버 응답을 기다리지 않는다', async () => {
    // 전송이 끝나지 않아도(응답 대기) 이미 울렸어야 한다.
    mockHookState.sendMessage.mockImplementationOnce(() => new Promise(() => undefined));
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await act(async () => {
      fireEvent.changeText(view.getByTestId('normal-e2ee-input'), 'hello');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-e2ee-send'));
    });
    expect(mockHookState.sendMessage).toHaveBeenCalledTimes(1);
    expect(mockPlaySendSound).toHaveBeenCalledTimes(1);
    // 보내기를 **먼저** 시작하고 소리는 그 뒤에 — 소리가 보내기를 늦추지 않는다.
    expect(mockHookState.sendMessage.mock.invocationCallOrder[0]!).toBeLessThan(
      mockPlaySendSound.mock.invocationCallOrder[0]!,
    );
  });

  it('두 통을 보내면 두 번 — 보낼 때마다 한 번씩이다', async () => {
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    for (const text of ['one', 'two']) {
      await act(async () => {
        fireEvent.changeText(view.getByTestId('normal-e2ee-input'), text);
      });
      await act(async () => {
        fireEvent.press(view.getByTestId('normal-e2ee-send'));
      });
    }
    expect(mockHookState.sendMessage).toHaveBeenCalledTimes(2);
    expect(mockPlaySendSound).toHaveBeenCalledTimes(2);
  });

  it('공백뿐인 글은 보내지 않으니 울리지 않는다', async () => {
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await act(async () => {
      fireEvent.changeText(view.getByTestId('normal-e2ee-input'), '   ');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-e2ee-send'));
    });
    expect(mockPlaySendSound).not.toHaveBeenCalled();
  });

  it('이모티콘만 골라 보내도 한 번 울린다', async () => {
    const pack = STICKER_PACKS[0]!;
    const def = pack.stickers[0]!;
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-e2ee-sticker'));
    });
    await act(async () => {
      fireEvent.press(view.getByTestId(`sticker-${pack.id}-${def.id}`));
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-e2ee-send'));
    });
    expect(mockHookState.sendMessage).toHaveBeenCalledTimes(1);
    expect(mockPlaySendSound).toHaveBeenCalledTimes(1);
  });

  it('사진 여러 장을 한 번에 보내도 한 번만 울린다', async () => {
    const photo = (n: number) => ({
      bytes: new Uint8Array([n]),
      contentType: 'image/jpeg',
      originalSize: 1,
    });
    mockPickNormalImage.mockResolvedValueOnce([photo(1), photo(2), photo(3)]);
    mockMediaSendState.sendMedia.mockResolvedValue({
      mediaBody: { contentType: 'image/jpeg', originalSize: 1 },
      ciphertextSize: 17,
      messageId: new Uint8Array(16).fill(9),
    });
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await openAttachItem(view, 'Photos');
    expect(mockHookState.sendMediaMessage).toHaveBeenCalledTimes(3);
    expect(mockPlaySendSound).toHaveBeenCalledTimes(1);
    // 첫 장 보내기를 시작한 **뒤에** 울린다.
    expect(mockMediaSendState.sendMedia.mock.invocationCallOrder[0]!).toBeLessThan(
      mockPlaySendSound.mock.invocationCallOrder[0]!,
    );
  });

  it('사진 고르기를 취소하면 울리지 않는다', async () => {
    mockPickNormalImage.mockResolvedValueOnce(null);
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await openAttachItem(view, 'Photos');
    expect(mockPickNormalImage).toHaveBeenCalled();
    expect(mockPlaySendSound).not.toHaveBeenCalled();
  });

  it('동영상을 고르면 한 번 울리고, 취소하면 울리지 않는다', async () => {
    mockMediaSendState.sendMedia.mockResolvedValueOnce({
      mediaBody: { originalSize: 4 },
      messageId: new Uint8Array(16),
    });
    mockPickNormalVideoRef.mockResolvedValueOnce({
      uri: 'file:///video/clip.mp4',
      size: 4,
      mime: 'video/mp4',
      name: 'clip.mp4',
    });
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await openAttachItem(view, 'Videos');
    expect(mockHookState.sendMediaMessage).toHaveBeenCalledTimes(1);
    expect(mockPlaySendSound).toHaveBeenCalledTimes(1);
    // '보내는 중' 말풍선(보내기 시작)을 띄운 **뒤에** 울린다.
    expect(mockMediaSendState.beginPreflight).toHaveBeenCalledTimes(1);
    expect(mockMediaSendState.beginPreflight.mock.invocationCallOrder[0]!).toBeLessThan(
      mockPlaySendSound.mock.invocationCallOrder[0]!,
    );

    mockPlaySendSound.mockClear();
    mockPickNormalVideoRef.mockResolvedValueOnce(null);
    await openAttachItem(view, 'Videos');
    expect(mockPlaySendSound).not.toHaveBeenCalled();
  });

  it('큰 동영상은 암호화 · 업로드를 시작한 뒤에 한 번 울린다', async () => {
    mockLargeVideoState.prepareLargeVideo.mockResolvedValueOnce('media-ref-body');
    mockPickNormalVideoRef.mockResolvedValueOnce({
      uri: 'file:///video/big.mp4',
      size: INLINE_VIDEO_MAX_BYTES + 1,
      mime: 'video/mp4',
      name: 'big.mp4',
    });
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await openAttachItem(view, 'Videos');
    expect(mockLargeVideoState.prepareLargeVideo).toHaveBeenCalledTimes(1);
    expect(mockHookState.sendMessage).toHaveBeenCalledWith('media-ref-body');
    expect(mockPlaySendSound).toHaveBeenCalledTimes(1);
    expect(mockLargeVideoState.prepareLargeVideo.mock.invocationCallOrder[0]!).toBeLessThan(
      mockPlaySendSound.mock.invocationCallOrder[0]!,
    );
  });

  it('실패한 메시지 재시도 · 받은 메시지에는 울리지 않는다', async () => {
    mockHookState.messages = [
      message({ messageId: 'm-fail', senderId: 'alice', status: 'failed', bodyText: 'oops' }),
      message({ messageId: 'm-in', senderId: 'bob', senderLabel: 'Bob', bodyText: 'incoming' }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-e2ee-retry-m-fail'));
    });
    expect(mockHookState.retryMessage).toHaveBeenCalledWith('m-fail');
    expect(mockPlaySendSound).not.toHaveBeenCalled();
  });
});

/**
 * 말풍선 묶음 (2026-10-23 · 카톡처럼). 사용자 제보: 내 말풍선마다 시각이 반복됐다.
 * 묶음 = 같은 사람 · 같은 날 · 같은 분. 시각은 묶음의 마지막 말풍선에만, 안읽음 수와
 * 보내는 중 · 실패 상태는 말풍선마다. 순수 판정은 `bubble-grouping.test.ts` 가 고정한다.
 */
describe('NormalE2eeChatThread — 말풍선 묶음 (같은 분 끝에만 시각)', () => {
  // 기기 시간대 기준 10:30 의 몇 초 — 라벨(`formatNormalMessageTime`)과 같은 축.
  const T = (second: number, minute = 30) => new Date(2026, 5, 24, 10, minute, second).getTime();
  const LABEL = formatNormalMessageTime(T(0));
  const rowOf = (view: RenderResult, id: string) =>
    within(view.getByTestId(`normal-e2ee-bubble-${id}`));

  it('내 말풍선 셋이 같은 분이면 시각은 마지막 말풍선에만 붙는다', async () => {
    mockHookState.messages = [
      message({ messageId: 'm-1', bodyText: 'one', timestamp: T(1) }),
      message({ messageId: 'm-2', bodyText: 'two', timestamp: T(20) }),
      message({ messageId: 'm-3', bodyText: 'three', timestamp: T(40) }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);

    expect(view.getAllByText(LABEL)).toHaveLength(1);
    expect(rowOf(view, 'm-3').queryByText(LABEL)).not.toBeNull();
    expect(rowOf(view, 'm-2').queryByText(LABEL)).toBeNull();
    expect(rowOf(view, 'm-1').queryByText(LABEL)).toBeNull();
  });

  it('분이 바뀌면 새 묶음이라 묶음마다 끝에 시각이 붙는다', async () => {
    mockHookState.messages = [
      message({ messageId: 'm-1', bodyText: 'one', timestamp: T(50) }),
      message({ messageId: 'm-2', bodyText: 'two', timestamp: T(5, 31) }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);

    expect(rowOf(view, 'm-1').queryByText(LABEL)).not.toBeNull();
    expect(rowOf(view, 'm-2').queryByText(formatNormalMessageTime(T(5, 31)))).not.toBeNull();
  });

  it('안읽음 수는 묶음 끝이 아니어도 말풍선마다 붙는다', async () => {
    mockUnread.of = (m) => (m.senderId === 'alice' ? 1 : 0);
    mockHookState.messages = [
      message({ messageId: 'm-1', bodyText: 'one', timestamp: T(1) }),
      message({ messageId: 'm-2', bodyText: 'two', timestamp: T(20) }),
      message({ messageId: 'm-3', bodyText: 'three', timestamp: T(40) }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);

    expect(view.getAllByTestId('unread-count-1')).toHaveLength(3);
    for (const id of ['m-1', 'm-2', 'm-3']) {
      expect(rowOf(view, id).queryByTestId('unread-count-1')).not.toBeNull();
    }
  });

  it('실패 상태와 재시도는 묶음 끝이 아닌 말풍선에도 그대로 남는다', async () => {
    mockHookState.messages = [
      message({ messageId: 'm-1', bodyText: 'oops', status: 'failed', timestamp: T(1) }),
      message({ messageId: 'm-2', bodyText: 'ok', timestamp: T(20) }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);

    const failed = rowOf(view, 'm-1');
    expect(failed.queryByText(LABEL)).toBeNull();
    expect(failed.getByText('failed')).toBeTruthy();
    expect(failed.getByTestId('normal-e2ee-retry-m-1')).toBeTruthy();
    expect(rowOf(view, 'm-2').getByText(LABEL)).toBeTruthy();
  });

  it('상대 묶음은 이름이 첫 말풍선에, 시각이 마지막 말풍선에 붙는다', async () => {
    mockHookState.messages = [
      message({ messageId: 'b-1', senderId: 'bob', senderLabel: 'Bob', timestamp: T(1) }),
      message({ messageId: 'b-2', senderId: 'bob', senderLabel: 'Bob', timestamp: T(30) }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);

    const head = rowOf(view, 'b-1');
    const tail = rowOf(view, 'b-2');
    expect(head.queryAllByText('Bob').length).toBeGreaterThan(0);
    expect(head.queryByText(LABEL)).toBeNull();
    expect(tail.queryAllByText('Bob')).toHaveLength(0);
    expect(tail.getByText(LABEL)).toBeTruthy();
  });

  // 줄은 `memo` 라 보이는 값이 같으면 다시 안 그린다(`thread-row-memo`). 앞 말풍선은 자기
  // 메시지가 그대로라도 묶음 끝 판정이 바뀌므로 다시 그려져야 한다.
  //
  // 늦게 도착한 말풍선이 **사이에** 끼는 경우로 본다 — 맨 아래 줄은 끌어오기 후보(`pullable`)
  // 가 바뀌어 어차피 다시 그려지므로, 그 줄로 보면 묶음 판정이 비교에서 빠져도 통과해 버린다.
  it('늦게 온 말풍선이 같은 분에 끼면 앞 말풍선의 시각이 빠진다 (낡은 줄이 남지 않는다)', async () => {
    const later = message({
      messageId: 'b-1',
      senderId: 'bob',
      senderLabel: 'Bob',
      timestamp: T(50),
    });
    mockHookState.messages = [
      message({ messageId: 'm-1', bodyText: 'one', timestamp: T(1) }),
      later,
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    expect(rowOf(view, 'm-1').queryByText(LABEL)).not.toBeNull();

    mockHookState.messages = [
      message({ messageId: 'm-1', bodyText: 'one', timestamp: T(1) }),
      message({ messageId: 'm-2', bodyText: 'two', timestamp: T(30) }),
      later,
    ];
    await view.rerender(<NormalE2eeChatThread conversationId={ROOM} />);

    expect(rowOf(view, 'm-1').queryByText(LABEL)).toBeNull();
    expect(rowOf(view, 'm-2').queryByText(LABEL)).not.toBeNull();
  });
});

/**
 * 메시지 액션 메뉴 — 공용 `SignalMessageActionMenu` 로 교체된 배선.
 *
 * 예전 인라인 복사본은 '모두에게 삭제' 가 확인 단계 없이 탭 한 번에 즉시
 * 실행됐다 — 공용 메뉴의 계약("확인 단계는 4방이 같다")과 어긋났고 testID 도
 * 없어 스위트가 이 메뉴를 못 잡았다. 여기서 그 계약을 고정한다.
 */
describe('NormalE2eeChatThread — 액션 메뉴 (공용 SignalMessageActionMenu)', () => {
  it("'모두에게 삭제' 는 확인 단계를 거친다 — 첫 탭에 즉시 지워지지 않는다", async () => {
    mockHookState.messages = [
      message({ messageId: 'm-mine', senderId: 'alice', bodyText: 'mine' }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);

    await act(async () => {
      fireEvent(view.getByTestId('normal-e2ee-bubble-m-mine'), 'longPress');
    });
    // 메뉴의 '모두에게 삭제' 탭 — 아직 아무것도 지워지면 안 된다.
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-msg-action-delete-all'));
    });
    expect(mockSignalStoreDeleteMessage).not.toHaveBeenCalled();

    // 확인 pane 이 떠 있고, 거기서 [삭제] 를 눌러야 실제 삭제가 나간다.
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-msg-action-delete-all-confirm'));
    });
    expect(mockSignalStoreDeleteMessage).toHaveBeenCalledWith(ROOM, 'm-mine');
  });

  it("'나에게만 삭제' 도 확인 단계를 거친다", async () => {
    mockHookState.messages = [
      message({ messageId: 'm-mine2', senderId: 'alice', bodyText: 'mine too' }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);

    await act(async () => {
      fireEvent(view.getByTestId('normal-e2ee-bubble-m-mine2'), 'longPress');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-msg-action-delete-self'));
    });
    expect(mockSignalStoreDeleteMessage).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-msg-action-delete-self-confirm'));
    });
    expect(mockSignalStoreDeleteMessage).toHaveBeenCalledWith(ROOM, 'm-mine2');
  });

  it('상대 메시지에는 삭제 항목이 없다 — 공감 줄만 뜬다 (mine 판정)', async () => {
    mockHookState.messages = [
      message({ messageId: 'm-bob', senderId: 'bob', senderLabel: 'Bob', bodyText: 'their' }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);

    await act(async () => {
      fireEvent(view.getByTestId('normal-e2ee-bubble-m-bob'), 'longPress');
    });
    expect(view.getByTestId('normal-msg-action-react-heart')).toBeTruthy();
    expect(view.queryByTestId('normal-msg-action-delete-all')).toBeNull();
    expect(view.queryByTestId('normal-msg-action-delete-self')).toBeNull();
    // 남의 메시지는 고칠 수 없다 (2026-10-30 부터 내 글만 수정된다).
    expect(view.queryByTestId('normal-msg-action-edit')).toBeNull();
  });

  it("내 글을 '수정' 하면 수정본을 보낸다 — 칸에는 지금 글이 들어 있다 (2026-10-30)", async () => {
    mockHookState.messages = [
      message({ messageId: 'm-edit', senderId: 'alice', bodyText: '내일 7시' }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);

    await act(async () => {
      fireEvent(view.getByTestId('normal-e2ee-bubble-m-edit'), 'longPress');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-msg-action-edit'));
    });
    expect(view.getByTestId('normal-msg-action-edit-input').props.value).toBe('내일 7시');
    await act(async () => {
      fireEvent.changeText(view.getByTestId('normal-msg-action-edit-input'), '내일 8시');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-msg-action-edit-save'));
    });

    expect(mockHookState.sendMessage).toHaveBeenCalledTimes(1);
    const wire = (mockHookState.sendMessage as jest.Mock).mock.calls[0][0] as string;
    expect(decodeEditBodyText(wire)).toEqual({
      targetId: 'm-edit',
      authorId: 'alice',
      text: '내일 8시',
    });
  });

  it("보내는 중 · 미디어가 아닌 내 글만 '수정' 이 뜬다", async () => {
    mockHookState.messages = [
      message({ messageId: 'm-pending', senderId: 'alice', bodyText: 'x', status: 'pending' }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await act(async () => {
      fireEvent(view.getByTestId('normal-e2ee-bubble-m-pending'), 'longPress');
    });
    expect(view.queryByTestId('normal-msg-action-edit')).toBeNull();
  });

  it("댓글은 흐름에서 빠지고 원래 메시지 아래 '댓글 N' — 누르면 댓글 화면에 모아 보인다", async () => {
    mockHookState.messages = [
      message({
        messageId: 'm-q',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: '내일 7시?',
        timestamp: Date.UTC(2026, 5, 24, 10, 30, 1),
      }),
      message({
        messageId: 'm-c1',
        senderId: 'alice',
        bodyText: encodeCommentBodyText({ messageId: 'm-q', senderId: 'bob' }, '내일 7시?', '좋아'),
        timestamp: Date.UTC(2026, 5, 24, 10, 30, 2),
      }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);

    expect(view.queryByTestId('normal-e2ee-bubble-m-c1')).toBeNull();
    const chip = view.getByTestId('normal-e2ee-comments-m-q');
    expect(within(chip).getByText('💬 1')).toBeTruthy();

    await act(async () => {
      fireEvent.press(chip);
    });
    expect(view.getByTestId('comment-sheet-parent')).toBeTruthy();
    expect(within(view.getByTestId('comment-m-c1')).getByText('좋아')).toBeTruthy();
  });

  it("꾹 눌러 '댓글' → 댓글 화면에서 보내면 댓글 봉투로 보낸다", async () => {
    mockHookState.messages = [
      message({ messageId: 'm-q2', senderId: 'bob', senderLabel: 'Bob', bodyText: '점심 뭐 먹지' }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);

    await act(async () => {
      fireEvent(view.getByTestId('normal-e2ee-bubble-m-q2'), 'longPress');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-msg-action-comment'));
    });
    await waitFor(() => expect(view.getByTestId('comment-sheet-input')).toBeTruthy());
    await act(async () => {
      fireEvent.changeText(view.getByTestId('comment-sheet-input'), '김밥!');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('comment-sheet-send'));
    });

    expect(mockHookState.sendMessage).toHaveBeenCalledTimes(1);
    const wire = (mockHookState.sendMessage as jest.Mock).mock.calls[0][0] as string;
    expect(decodeCommentBodyText(wire)).toEqual({ parentId: 'm-q2', text: '김밥!' });
  });

  it("수정본은 원본 말풍선에 접힌다 — 새 글 + '수정됨', 수정본 줄은 안 보인다", async () => {
    mockHookState.messages = [
      message({
        messageId: 'm-orig',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: '7시',
        timestamp: Date.UTC(2026, 5, 24, 10, 30, 1),
      }),
      message({
        messageId: 'm-fix',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: encodeEditBodyText({ messageId: 'm-orig', senderId: 'bob' }, '7시', '8시'),
        timestamp: Date.UTC(2026, 5, 24, 10, 30, 2),
      }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);

    expect(view.queryByTestId('normal-e2ee-bubble-m-fix')).toBeNull();
    const bubble = within(view.getByTestId('normal-e2ee-bubble-m-orig'));
    expect(bubble.getByText('8시')).toBeTruthy();
    expect(bubble.queryByText('7시')).toBeNull();
    expect(bubble.getByText('Edited')).toBeTruthy();
  });
});

/**
 * P2-CD Step 4 · 정상 1:1 방 폐기 — route param `conversationId` 가 곧 상대
 * user_id 다(서버 방 개념 없음). main 시절에는 `peer` prop → 대화 목록 순으로
 * peer 를 풀었고, 목록이 방을 아직 모르면 '' 이 되어 **저장까지 끝난 메시지가
 * 한 줄도 안 보이는** 회귀(QA#4)가 있었다. 이제 id 슬롯 자체가 peer 라 그 실패
 * 모드가 구조적으로 사라진다. 여기서는 그 불변식을 고정한다: 파이프라인 peer ≡
 * conversationId — signal · 정책 · TTL · presence 축이 전부 conversationId 를
 * 쓰므로, peer 를 다른 값으로 풀면 축이 갈라진다.
 */
describe('NormalE2eeChatThread — 작성 중 표시는 상대만 (2026-10-31)', () => {
  afterEach(() => {
    useTypingStore.getState().reset();
  });

  it('다른 사람이 상대 키(방 id = 상대)로 보낸 신호는 그리지 않고, 상대의 신호만 그린다', async () => {
    mockHookState.messages = [message({ messageId: 'm-1', senderId: 'bob', bodyText: 'hi' })];
    const view = await render(<NormalE2eeChatThread conversationId="bob" />);
    await act(async () => {
      applyTypingEvent({ sender: 'mallory', conversation_id: 'bob', state: 'start' }, Date.now());
    });
    expect(view.queryByTestId('typing-indicator')).toBeNull();
    await act(async () => {
      applyTypingEvent({ sender: 'bob', conversation_id: null, state: 'start' }, Date.now());
    });
    expect(view.getByTestId('typing-indicator')).toBeTruthy();
  });
});

describe('NormalE2eeChatThread — peer 축 (conversationId ≡ peerUserId)', () => {
  afterEach(() => {
    mockRoomsRef.list = MOCK_ROOMS;
  });

  it('목록이 이 방을 몰라도 id 슬롯이 곧 peer — 파이프라인이 바로 열린다 (QA#4 구조적 해소)', async () => {
    mockRoomsRef.list = [];
    mockHookState.lastPeerUserId = 'UNSET';

    await render(<NormalE2eeChatThread conversationId="bob" />);

    expect(mockHookState.lastPeerUserId).toBe('bob');
  });

  it('라우트 호환용 `peer` prop 은 소비하지 않는다 — 다른 값이 와도 축이 갈라지지 않는다', async () => {
    mockRoomsRef.list = [];
    mockHookState.lastPeerUserId = 'UNSET';

    await render(<NormalE2eeChatThread conversationId="bob" peer="stale-peer" />);

    expect(mockHookState.lastPeerUserId).toBe('bob');
  });

  it('목록에 participants 가 있어도 거기서 peer 를 유도하지 않는다 (main 식 해석 재도입 방지)', async () => {
    // ROOM 은 목록에 participants=['alice','bob'] 로 있다 — main 식 해석이라면
    // 'bob' 이 나왔겠지만, Step 4 이후에는 conversationId 그대로여야 한다.
    mockHookState.lastPeerUserId = 'UNSET';

    await render(<NormalE2eeChatThread conversationId={ROOM} />);

    expect(mockHookState.lastPeerUserId).toBe(ROOM);
  });
});

describe('NormalE2eeChatThread — 발신자 이름', () => {
  // 요약 행이 있는 방은 제목이 이미 상대 이름으로 풀린다. 진짜 회귀는 **요약이 없는
  // 방**이다 — `use-local-normal-conversations` 가 이력 0 인 방을 건너뛰어서
  // (`!hasHistory && !includeEmpty → continue`) 막 만든 방에는 요약 자체가 없고,
  // 그때 제목도 말풍선 라벨도 raw 계정 아이디로 떨어졌다.
  afterEach(() => {
    mockRoomsRef.list = MOCK_ROOMS;
  });

  it('요약이 없는 새 방에서도 라벨이 표시명으로 뜬다 (raw 아이디 금지)', async () => {
    mockRoomsRef.list = [];
    mockHookState.messages = [message({ messageId: 'm-9', senderId: 'bob', bodyText: 'ping' })];

    const view = await render(<NormalE2eeChatThread conversationId="bob" />);
    try {
      expect(view.queryByText('밥형')).not.toBeNull();
      expect(view.queryByText('bob')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('픽스처가 senderLabel 을 주면 그걸 그대로 쓴다 (`?? peerLabel` 순서 고정)', async () => {
    mockHookState.messages = [
      message({ messageId: 'm-10', senderId: 'bob', senderLabel: 'Bob', bodyText: 'ping' }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    try {
      expect(view.queryByText('Bob')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });
});

/**
 * 2026-10-27 — 한쪽 추가 · 비공개 계정 · 차단. 상대와의 관계(`usePeerRelation`)가 방에 미치는 것:
 *   - 친구 아님 · 나를 추가함 → "친구가 아닌 사용자예요" 배너(추가 / 차단). 입력창은 그대로.
 *   - 차단함 → "차단한 사용자예요" 배너(차단 해제) + 입력창 잠금.
 *   - 승인 대기(비공개 계정) → 배너 없이 입력창만 잠금.
 *   - 친구 · 추가함 · 받은 요청 · 아직 모름 → 아무것도 없다.
 *   - 서버가 한쪽 추가를 모르면(옛 서버) 관계와 무관하게 예전 화면 그대로다.
 */
describe('NormalE2eeChatThread — 친구가 아닌 사람 배너 · 입력창 잠금', () => {
  async function renderAs(relation: string, capable = true) {
    mockPeer.relation = relation;
    mockPeer.capable = capable;
    return render(<NormalE2eeChatThread conversationId="bob" />);
  }

  it.each(['none', 'follower'])(
    '%s → 친구가 아닌 사용자 배너, 입력창은 그대로',
    async (relation) => {
      useLanguageStore.setState({ language: 'ko' });
      const view = await renderAs(relation);
      try {
        expect(view.getByTestId('non-friend-banner-text').props.children).toBe(
          '친구가 아닌 사용자예요',
        );
        expect(view.getByTestId('non-friend-banner-add')).toBeTruthy();
        expect(view.getByTestId('non-friend-banner-block')).toBeTruthy();
        expect(view.queryByTestId('normal-e2ee-disabled')).toBeNull();
        expect(view.getByTestId('normal-e2ee-input')).toBeTruthy();
      } finally {
        await view.unmount();
      }
    },
  );

  it.each(['friend', 'following', 'incoming', 'unknown', 'self'])(
    '%s → 배너도 잠금도 없다',
    async (relation) => {
      const view = await renderAs(relation);
      try {
        expect(view.queryByTestId('non-friend-banner')).toBeNull();
        expect(view.queryByTestId('normal-e2ee-disabled')).toBeNull();
        expect(view.getByTestId('normal-e2ee-input')).toBeTruthy();
      } finally {
        await view.unmount();
      }
    },
  );

  it('옛 서버(capable=false)면 친구가 아니어도 예전 화면 그대로다', async () => {
    const view = await renderAs('none', false);
    try {
      expect(view.queryByTestId('non-friend-banner')).toBeNull();
      expect(view.getByTestId('normal-e2ee-input')).toBeTruthy();
    } finally {
      await view.unmount();
    }
  });

  it('차단함 → 차단 배너 + 입력창 대신 이유 한 줄', async () => {
    useLanguageStore.setState({ language: 'ko' });
    const view = await renderAs('blocked');
    try {
      expect(view.getByTestId('non-friend-banner-text').props.children).toBe('차단한 사용자예요');
      expect(view.getByTestId('non-friend-banner-unblock')).toBeTruthy();
      expect(view.queryByTestId('non-friend-banner-add')).toBeNull();
      expect(view.getByTestId('normal-e2ee-disabled').props.children).toBe(
        '차단한 사용자에게는 메시지를 보낼 수 없어요',
      );
      expect(view.queryByTestId('normal-e2ee-input')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('차단 직후 목록을 다시 받기 전에도 차단 스토어로 바로 차단 화면이 된다', async () => {
    useBlockedUsersStore.getState().add('bob');
    const view = await renderAs('none');
    try {
      expect(view.getByTestId('non-friend-banner-unblock')).toBeTruthy();
      expect(view.getByTestId('normal-e2ee-disabled')).toBeTruthy();
    } finally {
      await view.unmount();
    }
  });

  /**
   * 2026-10-29 — 차단 스토어가 **저장분뿐**이면(로그아웃 뒤 남은 사본 — 그 사이 다른 기기에서 풀었을
   * 수 있다) 관계 목록을 받은 뒤에는 목록이 이긴다. 목록이 아직 없을 때만 저장분을 믿는다.
   */
  it('저장분만 차단이라고 하고 목록은 친구면 — 친구 방 그대로(차단 화면이 아니다)', async () => {
    useBlockedUsersStore.setState({ usernames: new Set(['bob']), loaded: false });
    const view = await renderAs('friend');
    try {
      expect(view.queryByTestId('non-friend-banner')).toBeNull();
      expect(view.queryByTestId('normal-e2ee-disabled')).toBeNull();
      expect(view.getByTestId('normal-e2ee-input')).toBeTruthy();
    } finally {
      await view.unmount();
    }
  });

  it('저장분만 차단이고 목록을 아직 못 받았으면 — 저장분대로 차단 화면', async () => {
    useBlockedUsersStore.setState({ usernames: new Set(['bob']), loaded: false });
    const view = await renderAs('unknown');
    try {
      expect(view.getByTestId('non-friend-banner-unblock')).toBeTruthy();
      expect(view.getByTestId('normal-e2ee-disabled')).toBeTruthy();
    } finally {
      await view.unmount();
    }
  });

  it('저장분만 차단이고 서버 차단 목록을 못 받아 관계가 none 이면 — 그래도 저장분대로 차단 화면', async () => {
    // 차단 목록 요청이 실패하면 관계 목록은 차단 없이 계산돼 none 이 된다(차단은 양쪽 추가를 지운다).
    // 그건 풀렸다는 증거가 아니다.
    useBlockedUsersStore.setState({ usernames: new Set(['bob']), loaded: false });
    const view = await renderAs('none');
    try {
      expect(view.getByTestId('non-friend-banner-unblock')).toBeTruthy();
      expect(view.getByTestId('normal-e2ee-disabled')).toBeTruthy();
    } finally {
      await view.unmount();
    }
  });

  it('이번 세션에 받은 서버 목록이 차단이라고 하면 목록이 늦어도 차단 화면', async () => {
    useBlockedUsersStore.getState().replaceAll([{ username: 'bob' }]);
    const view = await renderAs('none');
    try {
      expect(view.getByTestId('non-friend-banner-unblock')).toBeTruthy();
    } finally {
      await view.unmount();
    }
  });

  it('승인 대기(비공개 계정) → 배너 없이 입력창만 잠근다', async () => {
    useLanguageStore.setState({ language: 'ko' });
    const view = await renderAs('requested');
    try {
      expect(view.queryByTestId('non-friend-banner')).toBeNull();
      expect(view.getByTestId('normal-e2ee-disabled').props.children).toBe(
        '상대가 수락하면 메시지를 보낼 수 있어요',
      );
    } finally {
      await view.unmount();
    }
  });

  /**
   * 2026-10-29 — 친구 아닌 상대가 비공개 계정이면 방을 여는 순간부터 잠근다. 예전에는 입력창이
   * 열려 있어서 써서 보낸 뒤에야 말풍선의 "재시도 · 상대가 수락하면…" 으로 알았다.
   */
  it('친구 아님 + 비공개 계정 → 배너(추가 / 차단)는 그대로, 입력창은 처음부터 잠근다', async () => {
    useLanguageStore.setState({ language: 'ko' });
    mockPeerPrivacy.isPrivate = true;
    const view = await renderAs('none');
    try {
      expect(view.getByTestId('non-friend-banner-text').props.children).toBe(
        '친구가 아닌 사용자예요',
      );
      expect(view.getByTestId('non-friend-banner-add')).toBeTruthy();
      expect(view.getByTestId('non-friend-banner-block')).toBeTruthy();
      expect(view.getByTestId('normal-e2ee-disabled').props.children).toBe(
        '상대가 수락하면 메시지를 보낼 수 있어요',
      );
      expect(view.queryByTestId('normal-e2ee-input')).toBeNull();
      expect(mockPeerPrivacy.calls).toContainEqual(['bob', true]);
    } finally {
      await view.unmount();
    }
  });

  it.each([false, null])(
    '친구 아님 + 공개 여부 %s(공개 · 모름) → 입력창은 그대로',
    async (isPrivate) => {
      mockPeerPrivacy.isPrivate = isPrivate;
      const view = await renderAs('none');
      try {
        expect(view.getByTestId('non-friend-banner')).toBeTruthy();
        expect(view.queryByTestId('normal-e2ee-disabled')).toBeNull();
        expect(view.getByTestId('normal-e2ee-input')).toBeTruthy();
      } finally {
        await view.unmount();
      }
    },
  );

  it('나를 추가한 사람(follower)은 비공개여도 잠그지 않는다 — 공개 여부를 묻지도 않는다', async () => {
    mockPeerPrivacy.isPrivate = true;
    const view = await renderAs('follower');
    try {
      expect(view.getByTestId('non-friend-banner')).toBeTruthy();
      expect(view.queryByTestId('normal-e2ee-disabled')).toBeNull();
      expect(mockPeerPrivacy.calls.every(([, enabled]) => !enabled)).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it.each(['friend', 'following', 'incoming', 'unknown'])(
    '%s 방은 공개 여부를 묻지 않는다(프로필 조회 없음)',
    async (relation) => {
      mockPeerPrivacy.isPrivate = true;
      const view = await renderAs(relation);
      try {
        expect(view.queryByTestId('normal-e2ee-disabled')).toBeNull();
        expect(mockPeerPrivacy.calls.every(([, enabled]) => !enabled)).toBe(true);
      } finally {
        await view.unmount();
      }
    },
  );

  it('잠긴 채로 상대가 수락해 친구가 되거나 공개로 바꾸면 그 자리에서 풀린다', async () => {
    mockPeerPrivacy.isPrivate = true;
    const view = await renderAs('none');
    try {
      expect(view.getByTestId('normal-e2ee-disabled')).toBeTruthy();

      // 배너의 "추가" → 승인 대기 — 같은 문구로 계속 잠겨 있다(배너는 사라진다).
      mockPeer.relation = 'requested';
      await view.rerender(<NormalE2eeChatThread conversationId="bob" />);
      expect(view.queryByTestId('non-friend-banner')).toBeNull();
      expect(view.getByTestId('normal-e2ee-disabled')).toBeTruthy();

      // 상대가 수락 → 친구.
      mockPeer.relation = 'friend';
      await view.rerender(<NormalE2eeChatThread conversationId="bob" />);
      expect(view.queryByTestId('normal-e2ee-disabled')).toBeNull();
      expect(view.getByTestId('normal-e2ee-input')).toBeTruthy();

      // 다시 친구 아님 + 비공개 → 잠김, 상대가 공개로 바꾸면(프로필 다시 받음) 풀린다.
      mockPeer.relation = 'none';
      await view.rerender(<NormalE2eeChatThread conversationId="bob" />);
      expect(view.getByTestId('normal-e2ee-disabled')).toBeTruthy();
      mockPeerPrivacy.isPrivate = false;
      await view.rerender(<NormalE2eeChatThread conversationId="bob" />);
      expect(view.queryByTestId('normal-e2ee-disabled')).toBeNull();
      expect(view.getByTestId('normal-e2ee-input')).toBeTruthy();
    } finally {
      await view.unmount();
    }
  });

  /**
   * 2026-10-29 — 승인 대기 중 상대가 공개로 바꾸면 서버는 대기 중인 요청을 승인으로 치고 WS 로 알리지
   * 않는다. 승인 대기 방도 공개 여부를 묻고(잠근 동안 주기적으로), 공개로 바뀌면 그 자리에서 푼다.
   */
  it('승인 대기 → 공개 여부를 묻고, 상대가 공개로 바꾸면 그 자리에서 풀린다', async () => {
    mockPeerPrivacy.isPrivate = true;
    const view = await renderAs('requested');
    try {
      expect(mockPeerPrivacy.calls).toContainEqual(['bob', true]);
      expect(view.getByTestId('normal-e2ee-disabled')).toBeTruthy();

      mockPeerPrivacy.isPrivate = false;
      await view.rerender(<NormalE2eeChatThread conversationId="bob" />);
      expect(view.queryByTestId('normal-e2ee-disabled')).toBeNull();
      expect(view.queryByTestId('non-friend-banner')).toBeNull();
      expect(view.getByTestId('normal-e2ee-input')).toBeTruthy();
    } finally {
      await view.unmount();
    }
  });

  /**
   * 2026-10-29 — 이모티콘 판을 열고 하나 골라 둔 채로 입력창이 잠기면(배너에서 차단 · 비공개 확인 ·
   * 승인 대기) 판과 미리보기를 닫고, 잠긴 입력창이 홈 인디케이터 여백을 진다. 예전에는 판만 숨고
   * 여백은 0 이라 잠금 문구가 홈 인디케이터 위에 깔렸고, 미리보기(✕)가 잠긴 입력창 위에 남았다.
   */
  it('이모티콘 판을 연 채로 잠기면 판 · 미리보기를 닫고 하단 여백은 입력창이 진다', async () => {
    const pack = STICKER_PACKS[0]!;
    const def = pack.stickers[0]!;
    /** 위로 올라가며 처음 만나는 paddingBottom — 입력창 바깥 틀이다. */
    const firstPaddingBottom = (node: { parent: unknown; props: { style?: unknown } } | null) => {
      for (let n = node; n !== null; n = n.parent as typeof node) {
        const pad = (
          RNStyleSheet.flatten(n.props.style as never) as { paddingBottom?: number } | undefined
        )?.paddingBottom;
        if (pad !== undefined) return pad;
      }
      return undefined;
    };
    const ui = () => (
      <SafeAreaInsetsContext.Provider value={{ top: 0, right: 0, bottom: 34, left: 0 }}>
        <NormalE2eeChatThread conversationId="bob" />
      </SafeAreaInsetsContext.Provider>
    );

    mockPeer.relation = 'none';
    mockPeer.capable = true;
    const view = await render(ui());
    try {
      await act(async () => {
        fireEvent.press(view.getByTestId('normal-e2ee-sticker'));
      });
      await act(async () => {
        fireEvent.press(view.getByTestId(`sticker-${pack.id}-${def.id}`));
      });
      expect(view.getByTestId('sticker-panel')).toBeTruthy();
      expect(view.getByTestId('sticker-draft')).toBeTruthy();

      // 배너에서 차단 → 입력창이 잠긴다.
      mockPeer.relation = 'blocked';
      await view.rerender(ui());
      expect(view.queryByTestId('sticker-panel')).toBeNull();
      expect(view.queryByTestId('sticker-draft')).toBeNull();
      expect(firstPaddingBottom(view.getByTestId('normal-e2ee-disabled') as never)).toBe(
        COMPOSER_BAR_PAD + 34,
      );

      // 다시 풀려도 판 · 골라 둔 것은 돌아오지 않는다(잠길 때 닫고 버렸다).
      mockPeer.relation = 'none';
      await view.rerender(ui());
      expect(view.getByTestId('normal-e2ee-input')).toBeTruthy();
      expect(view.queryByTestId('sticker-panel')).toBeNull();
      expect(view.queryByTestId('sticker-draft')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('옛 서버(capable=false)면 비공개여도 잠그지 않는다', async () => {
    mockPeerPrivacy.isPrivate = true;
    const view = await renderAs('none', false);
    try {
      expect(view.queryByTestId('normal-e2ee-disabled')).toBeNull();
      expect(view.getByTestId('normal-e2ee-input')).toBeTruthy();
    } finally {
      await view.unmount();
    }
  });

  it('추가를 누르면 상대 username 으로 추가한다', async () => {
    const view = await renderAs('none');
    try {
      await act(async () => {
        fireEvent.press(view.getByTestId('non-friend-banner-add'));
      });
      expect(mockRelationActions.follow).toHaveBeenCalledWith('bob');
    } finally {
      await view.unmount();
    }
  });

  it('차단은 확인 창을 거친다 — 첫 탭에 바로 차단하지 않는다', async () => {
    const view = await renderAs('follower');
    try {
      await act(async () => {
        fireEvent.press(view.getByTestId('non-friend-banner-block'));
      });
      expect(mockRelationActions.block).not.toHaveBeenCalled();
      await act(async () => {
        fireEvent.press(view.getByTestId('confirm-block-confirm'));
      });
      expect(mockRelationActions.block).toHaveBeenCalledWith('bob', expect.any(Object));
    } finally {
      await view.unmount();
    }
  });

  it('차단 해제도 확인 창을 거친다', async () => {
    const view = await renderAs('blocked');
    try {
      await act(async () => {
        fireEvent.press(view.getByTestId('non-friend-banner-unblock'));
      });
      expect(mockRelationActions.unblock).not.toHaveBeenCalled();
      await act(async () => {
        fireEvent.press(view.getByTestId('confirm-unblock-confirm'));
      });
      expect(mockRelationActions.unblock).toHaveBeenCalledWith('bob', expect.any(Object));
    } finally {
      await view.unmount();
    }
  });

  it('검색 중에는 배너를 숨긴다(상단바를 갈아끼우는 것과 같은 이유)', async () => {
    const view = await renderAs('none');
    try {
      expect(view.getByTestId('non-friend-banner')).toBeTruthy();
      await act(async () => {
        fireEvent.press(view.getByTestId('chat-header-search'));
      });
      expect(view.queryByTestId('non-friend-banner')).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});

/**
 * 2026-10-27 — 비밀 대화는 서로 추가한 친구끼리만. 첨부 메뉴의 "비밀 채팅 공유" 는 관계가
 * 친구일 때만 뜬다(한쪽 추가 · 모르는 사람 · 아직 모름 · 차단 모두 숨김).
 */
describe('NormalE2eeChatThread — 비밀 채팅 공유는 친구에게만', () => {
  async function attachOptionsFor(relation: string, capable = true) {
    mockPeer.relation = relation;
    mockPeer.capable = capable;
    const view = await render(<NormalE2eeChatThread conversationId="bob" />);
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-e2ee-attach'));
    });
    return view;
  }

  it('친구면 뜬다', async () => {
    const view = await attachOptionsFor('friend');
    try {
      expect(view.queryByTestId('attach-secret-shortcut')).not.toBeNull();
      // 다른 항목은 그대로다.
      expect(view.queryByTestId('attach-friend')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('옛 서버여도 친구면 뜬다(서로 추가 = 옛 친구 그대로)', async () => {
    const view = await attachOptionsFor('friend', false);
    try {
      expect(view.queryByTestId('attach-secret-shortcut')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it.each(['following', 'follower', 'none', 'unknown'])('%s 면 안 뜬다', async (relation) => {
    const view = await attachOptionsFor(relation);
    try {
      expect(view.queryByTestId('attach-secret-shortcut')).toBeNull();
      expect(view.queryByTestId('attach-friend')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it.each(['requested', 'blocked'])('%s 면 입력창째 잠겨 첨부 버튼부터 없다', async (relation) => {
    mockPeer.relation = relation;
    mockPeer.capable = true;
    const view = await render(<NormalE2eeChatThread conversationId="bob" />);
    try {
      expect(view.queryByTestId('normal-e2ee-attach')).toBeNull();
      expect(view.getByTestId('normal-e2ee-disabled')).toBeTruthy();
    } finally {
      await view.unmount();
    }
  });
});

describe('NormalE2eeChatThread — 친구가 아닌 사람의 방 제목', () => {
  afterEach(() => {
    mockRoomsRef.list = MOCK_ROOMS;
  });

  it('요약 제목이 상대 아이디 그대로면 친구가 아니어도 표시명 리졸버로 닉네임을 찾는다', async () => {
    // 모르는 사람이 먼저 보낸 방 — 로컬 요약 제목이 username 그대로다(`use-local-normal-conversations`).
    mockRoomsRef.list = [
      {
        conversation_id: 'stranger',
        type: 'normal',
        participant_user_ids: ['alice', 'stranger'],
        unread_count: 0,
      },
    ];
    mockHookState.messages = [
      // 파이프라인은 senderLabel 을 안 채운다 — 말풍선 이름은 방 제목(`peerLabel`)으로 떨어진다.
      message({
        messageId: 'm-11',
        senderId: 'stranger',
        senderLabel: undefined,
        bodyText: '안녕하세요',
      }),
    ];
    mockPeer.relation = 'none';
    mockPeer.capable = true;
    const view = await render(<NormalE2eeChatThread conversationId="stranger" />);
    try {
      // 헤더 제목 + 말풍선 이름 둘 다 — 친구 캐시(`useDisplayName`)만 봤다면 'stranger' 가 찍힌다.
      expect(view.queryAllByText('낯선이').length).toBeGreaterThanOrEqual(2);
      expect(view.queryByText('stranger')).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});

describe('NormalE2eeChatThread — 수정 · 댓글 보강 (2026-10-31)', () => {
  it('고친 메시지를 모두에게서 지우면 수정본 줄에도 삭제 신호를 보내고 함께 지운다', async () => {
    mockFindEditRowIds.mockResolvedValue(['e-fix']);
    mockHookState.messages = [message({ messageId: 'm-mine', senderId: 'alice', bodyText: '8시' })];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await act(async () => {
      fireEvent(view.getByTestId('normal-e2ee-bubble-m-mine'), 'longPress');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-msg-action-delete-all'));
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-msg-action-delete-all-confirm'));
    });
    expect(mockFindEditRowIds).toHaveBeenCalledWith(ROOM, 'm-mine', 'alice');
    expect(mockPostSignalMutate.mock.calls.map((c) => c[0])).toEqual([
      { type: 'delete', localMessageId: 'm-mine', peerUserId: ROOM },
      { type: 'delete', localMessageId: 'e-fix', peerUserId: ROOM },
    ]);
    expect(mockSignalStoreDeleteMessage).toHaveBeenCalledWith(ROOM, 'm-mine');
    expect(mockSignalStoreDeleteMessage).toHaveBeenCalledWith(ROOM, 'e-fix');
  });

  it('나에게서 지울 때도 작성자의 수정본 줄을 함께 지운다(신호는 없다)', async () => {
    mockFindEditRowIds.mockResolvedValue(['e-fix']);
    mockHookState.messages = [message({ messageId: 'm-mine', senderId: 'alice', bodyText: '8시' })];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await act(async () => {
      fireEvent(view.getByTestId('normal-e2ee-bubble-m-mine'), 'longPress');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-msg-action-delete-self'));
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-msg-action-delete-self-confirm'));
    });
    expect(mockSignalStoreDeleteMessage).toHaveBeenCalledWith(ROOM, 'e-fix');
    expect(mockPostSignalMutate).not.toHaveBeenCalled();
  });

  async function editTo(view: RenderResult, id: string, text: string) {
    await act(async () => {
      fireEvent(view.getByTestId(`normal-e2ee-bubble-${id}`), 'longPress');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-msg-action-edit'));
    });
    await act(async () => {
      fireEvent.changeText(view.getByTestId('normal-msg-action-edit-input'), text);
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-msg-action-edit-save'));
    });
  }

  it('수정본은 원격 알림 없이 보내고, 타이머 없는 원본을 고친 수정본에는 타이머를 걸지 않는다', async () => {
    mockPolicy.disappearAfterSec = 30;
    mockHookState.sendMessage.mockResolvedValueOnce('e-new');
    mockHookState.messages = [message({ messageId: 'm-edit', senderId: 'alice', bodyText: '7시' })];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await editTo(view, 'm-edit', '8시');
    expect(mockHookState.sendMessage).toHaveBeenCalledTimes(1);
    expect(mockHookState.sendMessage.mock.calls[0]?.[1]).toEqual({ silent: true });
    // 원본은 타이머를 켜기 전에 보낸 것(사라질 시각 없음) — 방 타이머(30초)를 걸면 30초 뒤 고치기 전
    // 글로 돌아간다.
    expect(mockDisappearOnSend).not.toHaveBeenCalled();
  });

  it('사라지는 원본을 고치면 수정본에 원본이 남은 시간만큼 사라짐을 건다(옛 앱용)', async () => {
    mockPolicy.disappearAfterSec = 30;
    mockRemainingSec.set('m-edit', 12);
    mockHookState.sendMessage.mockResolvedValueOnce('e-new');
    mockHookState.messages = [message({ messageId: 'm-edit', senderId: 'alice', bodyText: '7시' })];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await editTo(view, 'm-edit', '8시');
    // 방 설정(30초)이 아니라 원본이 남은 12초 — 원본과 같이 사라진다.
    expect(mockDisappearOnSend.mock.calls).toEqual([['e-new', 12]]);
  });

  it('보통 메시지는 알림 표시 없이 예전처럼 보낸다', async () => {
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await act(async () => {
      fireEvent.changeText(view.getByTestId('normal-e2ee-input'), '안녕');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-e2ee-send'));
    });
    expect(mockHookState.sendMessage).toHaveBeenCalledTimes(1);
    expect(mockHookState.sendMessage.mock.calls[0]?.[1]).toBeUndefined();
  });

  it('수정본을 못 보냈으면 알리고, 다시 보내기를 누르면 그 줄을 다시 보낸다', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    try {
      mockHookState.sendMessage.mockImplementationOnce(async () => {
        mockStoreRows.set('bob', [{ messageId: 'e-new', status: 'failed' }]);
        mockStoreRows.set(ROOM, [{ messageId: 'e-new', status: 'failed' }]);
        return 'e-new';
      });
      mockHookState.messages = [
        message({ messageId: 'm-edit', senderId: 'alice', bodyText: '7시' }),
      ];
      const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
      await editTo(view, 'm-edit', '8시');
      expect(alert).toHaveBeenCalledTimes(1);
      const buttons = alert.mock.calls[0]?.[2] as { text: string; onPress?: () => void }[];
      const retry = buttons.find((b) => b.onPress !== undefined);
      await act(async () => {
        retry?.onPress?.();
      });
      expect(mockHookState.retryMessage).toHaveBeenCalledWith('e-new');
    } finally {
      alert.mockRestore();
    }
  });

  it("보내는 중 · 실패 · 3초 뒤 사라지는 메시지에는 '댓글' 이 없다", async () => {
    const { encodeTtlBodyText } = require('@/features/chats/normal-ttl-body-codec') as {
      encodeTtlBodyText: (sec: number, body: string) => string;
    };
    mockHookState.messages = [
      message({ messageId: 'm-failed', senderId: 'alice', bodyText: 'x', status: 'failed' }),
      message({
        messageId: 'm-ttl',
        senderId: 'alice',
        bodyText: encodeTtlBodyText(3, '펑'),
        timestamp: Date.UTC(2026, 5, 24, 10, 31),
      }),
      message({
        messageId: 'm-ok',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: '보통',
        timestamp: Date.UTC(2026, 5, 24, 10, 32),
      }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    for (const id of ['m-failed', 'm-ttl']) {
      await act(async () => {
        fireEvent(view.getByTestId(`normal-e2ee-bubble-${id}`), 'longPress');
      });
      expect(view.queryByTestId('normal-msg-action-comment')).toBeNull();
      await act(async () => {
        fireEvent.press(view.getByTestId('normal-msg-action-cancel'));
      });
    }
    await act(async () => {
      fireEvent(view.getByTestId('normal-e2ee-bubble-m-ok'), 'longPress');
    });
    expect(view.getByTestId('normal-msg-action-comment')).toBeTruthy();
  });

  it("받은 3초펑에도 '댓글' 이 없다 — 껍질 없이 저장돼도 3초펑 예약을 본다", async () => {
    // 맨 위에서 import 하면 저장소 mock 공장이 그 mock 값들이 만들어지기 전에 돈다 — 여기서 꺼낸다.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { rememberTtl, cancelTtlForConversation } = require('@/features/chats/ttl-schedule') as {
      rememberTtl: (conversationId: string, messageId: string, sec: number) => void;
      cancelTtlForConversation: (conversationId: string) => void;
    };
    // 받는 쪽 저장 규칙 그대로 — 본문은 껍질을 벗긴 글이고, 타이머는 예약으로만 남는다.
    rememberTtl(ROOM, 'm-ttl-in', 3);
    try {
      mockHookState.messages = [
        message({ messageId: 'm-ttl-in', senderId: 'bob', senderLabel: 'Bob', bodyText: '펑' }),
        message({
          messageId: 'm-ok',
          senderId: 'bob',
          senderLabel: 'Bob',
          bodyText: '보통',
          timestamp: Date.UTC(2026, 5, 24, 10, 32),
        }),
      ];
      const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
      await act(async () => {
        fireEvent(view.getByTestId('normal-e2ee-bubble-m-ttl-in'), 'longPress');
      });
      expect(view.queryByTestId('normal-msg-action-comment')).toBeNull();
      await act(async () => {
        fireEvent.press(view.getByTestId('normal-msg-action-cancel'));
      });
      await act(async () => {
        fireEvent(view.getByTestId('normal-e2ee-bubble-m-ok'), 'longPress');
      });
      expect(view.getByTestId('normal-msg-action-comment')).toBeTruthy();
    } finally {
      cancelTtlForConversation(ROOM);
    }
  });

  it("못 보낸 댓글은 '댓글 N' 에서 빼고 '실패' 만 붙인다 — 댓글 화면에서 눌러 다시 보낸다", async () => {
    mockHookState.messages = [
      message({ messageId: 'm-q', senderId: 'bob', senderLabel: 'Bob', bodyText: '내일 7시?' }),
      message({
        messageId: 'c-fail',
        senderId: 'alice',
        status: 'failed',
        bodyText: encodeCommentBodyText({ messageId: 'm-q', senderId: 'bob' }, '내일 7시?', '좋아'),
        timestamp: Date.UTC(2026, 5, 24, 10, 31),
      }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    const chip = view.getByTestId('normal-e2ee-comments-m-q');
    expect(within(chip).getByText('💬 · Failed')).toBeTruthy();
    await act(async () => {
      fireEvent.press(chip);
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('comment-c-fail'));
    });
    expect(mockHookState.retryMessage).toHaveBeenCalledWith('c-fail');
  });

  it('원래 메시지가 없는 댓글은 방을 다 읽었으면 흐름에 남는다 — 지운 글(인용 사본)은 안 보인다', async () => {
    useToastStore.setState({ current: null });
    // 앨리스가 '모두에게서 삭제' 한 '내일 7시 X에서' 에 밥이 단 댓글 — 인용에 그 글이 사본으로 있다.
    mockHookState.messages = [
      message({
        messageId: 'c-orphan',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: encodeCommentBodyText(
          { messageId: 'gone', senderId: 'alice' },
          '내일 7시 X에서',
          '좋아',
        ),
      }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    const bubble = view.getByTestId('normal-e2ee-bubble-c-orphan');
    expect(within(bubble).getByText('좋아')).toBeTruthy();
    expect(view.queryByText('내일 7시 X에서')).toBeNull();
    expect(within(bubble).getByText('Original message not found')).toBeTruthy();
    // 인용은 눌러도 아무 데로 가지 않는다 — "위로 올려 더 불러오라" 는 안내도, 댓글 화면도 없다.
    expect(within(bubble).queryByLabelText('Go to the original message')).toBeNull();
    await act(async () => {
      fireEvent.press(within(bubble).getByTestId('reply-quote-block'));
    });
    expect(useToastStore.getState().current).toBeNull();
    expect(view.queryByTestId('comment-sheet')).toBeNull();
  });

  it('원래 메시지가 있는 보통 답장의 인용은 예전처럼 글을 보이고 누르면 간다', async () => {
    mockHookState.messages = [
      message({ messageId: 'm-q', senderId: 'alice', bodyText: '내일 7시?' }),
      message({
        messageId: 'r-1',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: encodeReplyBodyText(
          { messageId: 'm-q', senderId: 'alice', snippet: '내일 7시?' },
          '좋아',
        ),
        timestamp: Date.UTC(2026, 5, 24, 10, 31),
      }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    const bubble = view.getByTestId('normal-e2ee-bubble-r-1');
    expect(within(bubble).getByText('내일 7시?')).toBeTruthy();
    expect(within(bubble).queryByText('Original message not found')).toBeNull();
    expect(within(bubble).getByLabelText('Go to the original message')).toBeTruthy();
  });

  it('다른 메시지의 댓글 화면을 열면 쓰던 글이 따라오지 않는다', async () => {
    const q = (id: string, sec: number) =>
      message({
        messageId: id,
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: `글 ${id}`,
        timestamp: Date.UTC(2026, 5, 24, 10, 30, sec),
      });
    const c = (id: string, parent: string, sec: number) =>
      message({
        messageId: id,
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: encodeCommentBodyText({ messageId: parent, senderId: 'bob' }, 'p', '댓글'),
        timestamp: Date.UTC(2026, 5, 24, 10, 31, sec),
      });
    mockHookState.messages = [q('m-a', 1), q('m-b', 2), c('c-a', 'm-a', 1), c('c-b', 'm-b', 2)];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-e2ee-comments-m-a'));
    });
    await act(async () => {
      fireEvent.changeText(view.getByTestId('comment-sheet-input'), 'A 에 쓰던 글');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('comment-sheet-close'));
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-e2ee-comments-m-b'));
    });
    expect(view.getByTestId('comment-sheet-input').props.value).toBe('');
  });

  it('옛 앱이 댓글을 인용해 답장했으면 인용을 누를 때 그 댓글 화면이 열린다', async () => {
    const { encodeReplyBodyText } = require('@/features/chats/normal-reply-body-codec') as {
      encodeReplyBodyText: (
        quote: { messageId: string; senderId: string; snippet: string },
        text: string,
      ) => string;
    };
    mockHookState.messages = [
      message({ messageId: 'm-q', senderId: 'bob', senderLabel: 'Bob', bodyText: '내일 7시?' }),
      message({
        messageId: 'c-1',
        senderId: 'alice',
        bodyText: encodeCommentBodyText({ messageId: 'm-q', senderId: 'bob' }, '내일 7시?', '좋아'),
        timestamp: Date.UTC(2026, 5, 24, 10, 31),
      }),
      message({
        messageId: 'r-old',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: encodeReplyBodyText(
          { messageId: 'c-1', senderId: 'alice', snippet: '좋아' },
          '나도',
        ),
        timestamp: Date.UTC(2026, 5, 24, 10, 32),
      }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await act(async () => {
      fireEvent.press(view.getByTestId('reply-quote-block'));
    });
    expect(view.getByTestId('comment-sheet-parent')).toBeTruthy();
    expect(within(view.getByTestId('comment-c-1')).getByText('좋아')).toBeTruthy();
  });
});

/**
 * 2026-10-31 — 입력창이 잠긴 방(차단 · 승인 대기 · 친구 아닌 비공개 계정)은 수정 · 댓글도 막는다. 둘 다
 * 상대에게 보내는 메시지인데 예전엔 입력창 · 이모티콘 · 첨부만 잠겨서, 차단한 사람에게는 서버가 버리는데도
 * 보낸 것처럼 보였고(풀고 나면 양쪽 화면이 다르다) 승인 전에는 403 으로 늘 실패했다.
 */
describe('NormalE2eeChatThread — 잠긴 입력창은 수정 · 댓글도 막는다 (2026-10-31)', () => {
  const LOCKS: [string, string][] = [
    ['blocked', '차단한 사용자에게는 메시지를 보낼 수 없어요'],
    ['requested', '상대가 수락하면 메시지를 보낼 수 있어요'],
  ];
  const mine = () => message({ messageId: 'm-mine', senderId: 'alice', bodyText: '내 글' });
  const theirs = () =>
    message({
      messageId: 'm-peer',
      senderId: 'bob',
      senderLabel: 'Bob',
      bodyText: '상대 글',
      timestamp: Date.UTC(2026, 5, 24, 10, 31),
    });
  // 상대 글에 달린 댓글 — 상대가 단 것 하나, 내가 달다 못 보낸 것 하나.
  const comments = () => [
    message({
      messageId: 'c-peer',
      senderId: 'bob',
      senderLabel: 'Bob',
      bodyText: encodeCommentBodyText({ messageId: 'm-peer', senderId: 'bob' }, '상대 글', '어때'),
      timestamp: Date.UTC(2026, 5, 24, 10, 32),
    }),
    message({
      messageId: 'c-fail',
      senderId: 'alice',
      status: 'failed',
      bodyText: encodeCommentBodyText({ messageId: 'm-peer', senderId: 'bob' }, '상대 글', '좋아'),
      timestamp: Date.UTC(2026, 5, 24, 10, 33),
    }),
  ];

  async function renderAs(relation: string) {
    mockPeer.relation = relation;
    mockPeer.capable = true;
    return render(<NormalE2eeChatThread conversationId="bob" />);
  }

  async function longPress(view: RenderResult, id: string) {
    await act(async () => {
      fireEvent(view.getByTestId(`normal-e2ee-bubble-${id}`), 'longPress');
    });
  }

  async function closeMenu(view: RenderResult) {
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-msg-action-cancel'));
    });
  }

  async function openComments(view: RenderResult) {
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-e2ee-comments-m-peer'));
    });
  }

  async function editMine(view: RenderResult, text: string) {
    await longPress(view, 'm-mine');
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-msg-action-edit'));
    });
    await act(async () => {
      fireEvent.changeText(view.getByTestId('normal-msg-action-edit-input'), text);
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-msg-action-edit-save'));
    });
  }

  it.each(LOCKS)(
    '%s → 내 글에 수정이, 상대 글에 댓글이 없다 — 공감 · 삭제는 그대로',
    async (relation) => {
      mockHookState.messages = [mine(), theirs()];
      const view = await renderAs(relation);
      try {
        await longPress(view, 'm-mine');
        expect(view.queryByTestId('normal-msg-action-edit')).toBeNull();
        expect(view.queryByTestId('normal-msg-action-comment')).toBeNull();
        expect(view.getByTestId('normal-msg-action-delete-self')).toBeTruthy();
        expect(view.getByTestId('normal-msg-action-delete-all')).toBeTruthy();
        await closeMenu(view);
        await longPress(view, 'm-peer');
        expect(view.queryByTestId('normal-msg-action-comment')).toBeNull();
        expect(view.getByTestId('normal-msg-action-react-heart')).toBeTruthy();
      } finally {
        await view.unmount();
      }
    },
  );

  it.each(LOCKS)(
    "%s → '댓글 N' 을 누르면 댓글은 보이고 입력창 대신 '%s' · 못 보낸 댓글도 다시 안 보낸다",
    async (relation, label) => {
      useLanguageStore.setState({ language: 'ko' });
      mockHookState.messages = [theirs(), ...comments()];
      const view = await renderAs(relation);
      try {
        await openComments(view);
        expect(view.getByTestId('comment-sheet-parent')).toBeTruthy();
        expect(within(view.getByTestId('comment-c-peer')).getByText('어때')).toBeTruthy();
        expect(view.getByTestId('comment-sheet-disabled').props.children).toBe(label);
        expect(view.queryByTestId('comment-sheet-input')).toBeNull();
        expect(view.queryByTestId('comment-sheet-send')).toBeNull();
        await act(async () => {
          fireEvent.press(view.getByTestId('comment-c-fail'));
        });
        expect(mockHookState.retryMessage).not.toHaveBeenCalled();
      } finally {
        await view.unmount();
      }
    },
  );

  it('친구면 예전 그대로 — 수정 · 댓글이 뜨고, 댓글 화면에 입력창이 있고 못 보낸 댓글을 다시 보낸다', async () => {
    mockHookState.messages = [mine(), theirs(), ...comments()];
    const view = await renderAs('friend');
    try {
      await longPress(view, 'm-mine');
      expect(view.getByTestId('normal-msg-action-edit')).toBeTruthy();
      await closeMenu(view);
      await longPress(view, 'm-peer');
      expect(view.getByTestId('normal-msg-action-comment')).toBeTruthy();
      await closeMenu(view);
      await openComments(view);
      expect(view.getByTestId('comment-sheet-input')).toBeTruthy();
      expect(view.queryByTestId('comment-sheet-disabled')).toBeNull();
      await act(async () => {
        fireEvent.press(view.getByTestId('comment-c-fail'));
      });
      expect(mockHookState.retryMessage).toHaveBeenCalledWith('c-fail');
    } finally {
      await view.unmount();
    }
  });

  it('수정 칸을 연 채로 잠기면 저장해도 보내지 않는다', async () => {
    mockHookState.messages = [mine()];
    const view = await renderAs('friend');
    try {
      await longPress(view, 'm-mine');
      await act(async () => {
        fireEvent.press(view.getByTestId('normal-msg-action-edit'));
      });
      await act(async () => {
        fireEvent.changeText(view.getByTestId('normal-msg-action-edit-input'), '고친 글');
      });
      // 배너에서 차단 → 입력창이 잠긴다. 열려 있던 수정 칸은 남는다.
      mockPeer.relation = 'blocked';
      await view.rerender(<NormalE2eeChatThread conversationId="bob" />);
      expect(view.getByTestId('normal-e2ee-disabled')).toBeTruthy();
      await act(async () => {
        fireEvent.press(view.getByTestId('normal-msg-action-edit-save'));
      });
      expect(mockHookState.sendMessage).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
  });

  it('댓글 화면을 연 채로 잠기면 그 자리에서 입력창이 이유 한 줄로 바뀐다', async () => {
    mockHookState.messages = [theirs(), ...comments()];
    const view = await renderAs('friend');
    try {
      await openComments(view);
      await act(async () => {
        fireEvent.changeText(view.getByTestId('comment-sheet-input'), '쓰던 댓글');
      });
      mockPeer.relation = 'blocked';
      await view.rerender(<NormalE2eeChatThread conversationId="bob" />);
      expect(view.getByTestId('comment-sheet-parent')).toBeTruthy();
      expect(view.getByTestId('comment-sheet-disabled')).toBeTruthy();
      expect(view.queryByTestId('comment-sheet-input')).toBeNull();
      expect(mockHookState.sendMessage).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
  });

  it("수정본 알림이 떠 있는 동안 잠기면 '다시 보내기' 를 눌러도 보내지 않는다", async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    try {
      mockHookState.sendMessage.mockImplementationOnce(async () => {
        mockStoreRows.set('bob', [{ messageId: 'e-new', status: 'failed' }]);
        return 'e-new';
      });
      mockHookState.messages = [mine()];
      const view = await renderAs('friend');
      try {
        await editMine(view, '고친 글');
        const buttons = alert.mock.calls[0]?.[2] as { text: string; onPress?: () => void }[];
        const retry = buttons.find((b) => b.onPress !== undefined);
        expect(retry).toBeDefined();
        mockPeer.relation = 'blocked';
        await view.rerender(<NormalE2eeChatThread conversationId="bob" />);
        await act(async () => {
          retry?.onPress?.();
        });
        expect(mockHookState.retryMessage).not.toHaveBeenCalled();
      } finally {
        await view.unmount();
      }
    } finally {
      alert.mockRestore();
    }
  });

  it("고친 글을 보내는 사이 잠기면 실패 알림에 '다시 보내기' 가 없다", async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    try {
      let fail = (): void => undefined;
      mockHookState.sendMessage.mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            fail = () => {
              mockStoreRows.set('bob', [{ messageId: 'e-new', status: 'failed' }]);
              resolve('e-new');
            };
          }),
      );
      mockHookState.messages = [mine()];
      const view = await renderAs('friend');
      try {
        await editMine(view, '고친 글');
        expect(mockHookState.sendMessage).toHaveBeenCalledTimes(1);
        mockPeer.relation = 'blocked';
        await view.rerender(<NormalE2eeChatThread conversationId="bob" />);
        await act(async () => {
          fail();
        });
        expect(alert).toHaveBeenCalledTimes(1);
        // 버튼을 넘기지 않으면 '확인' 하나뿐이다.
        expect(alert.mock.calls[0]?.[2]).toBeUndefined();
      } finally {
        await view.unmount();
      }
    } finally {
      alert.mockRestore();
    }
  });
});

/**
 * 2026-10-31 — 비밀번호를 건 방(화면 잠금)은 앱을 벗어났다 돌아오면 방을 가린다. 댓글 화면은 스레드와
 * 다른 창(Modal)이라 스레드의 가림막이 닿지 않아, 앱 전환기에 원래 메시지 · 댓글이 그대로 보였다.
 */
describe('NormalE2eeChatThread — 화면 잠금은 댓글 화면도 가린다 (2026-10-31)', () => {
  // 가림막은 앱 상태가 바뀔 때 덮는다 — 구독을 잡아 두고 앱이 뒤로 간 것처럼 부른다.
  let appStateHandlers: ((state: AppStateStatus) => void)[] = [];
  let restoreAppState = (): void => undefined;
  beforeEach(() => {
    appStateHandlers = [];
    const listen = jest.spyOn(AppState, 'addEventListener');
    // RN 의 jest 목은 이미 jest.fn 이라 spyOn 이 그 함수를 그대로 돌려준다 — mockRestore 하면 기본 구현
    // (`{ remove }` 를 돌려준다)까지 지워져 뒤 테스트가 깨진다. 원래 구현을 다시 꽂아 되돌린다.
    const original = listen.getMockImplementation();
    restoreAppState = () => {
      listen.mockImplementation(original);
    };
    listen.mockImplementation((_type, handler) => {
      appStateHandlers.push(handler as (state: AppStateStatus) => void);
      return {
        remove: () => {
          appStateHandlers = appStateHandlers.filter((h) => h !== handler);
        },
      };
    });
  });
  afterEach(() => {
    restoreAppState();
  });

  const withComment = () => [
    message({ messageId: 'm-q', senderId: 'bob', senderLabel: 'Bob', bodyText: '내일 7시?' }),
    message({
      messageId: 'c-1',
      senderId: 'bob',
      senderLabel: 'Bob',
      bodyText: encodeCommentBodyText({ messageId: 'm-q', senderId: 'bob' }, '내일 7시?', '좋아'),
      timestamp: Date.UTC(2026, 5, 24, 10, 31),
    }),
  ];

  async function openCommentsAndLeaveApp(view: RenderResult) {
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-e2ee-comments-m-q'));
    });
    await act(async () => {
      for (const handler of [...appStateHandlers]) handler('background');
    });
  }

  it('잠긴 방이면 앱이 뒤로 갈 때 열어 둔 댓글 화면 안에도 가림막이 선다', async () => {
    mockPolicy.screenLockRequired = true;
    mockHookState.messages = withComment();
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await openCommentsAndLeaveApp(view);
    expect(within(view.getByTestId('comment-sheet')).getByTestId('screen-lock-cover')).toBeTruthy();
  });

  it('잠그지 않은 방이면 앱이 뒤로 가도 댓글 화면을 가리지 않는다', async () => {
    mockHookState.messages = withComment();
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await openCommentsAndLeaveApp(view);
    expect(view.getByTestId('comment-sheet-parent')).toBeTruthy();
    expect(view.queryByTestId('screen-lock-cover')).toBeNull();
  });
});

describe('NormalE2eeChatThread — 일반 채팅 모듈 보호 · 잠긴 메시지 (2026-11-01)', () => {
  const T0 = Date.UTC(2026, 5, 24, 10, 30, 1);
  const locked = (over: Partial<NormalMessage>): NormalMessage =>
    message({
      senderId: 'bob',
      senderLabel: 'Bob',
      bodyText: '',
      lockedByAuthorId: 'bob',
      protectedAuthor: true,
      sealedKind: 'msg',
      sealedTargetId: '',
      ...over,
    });

  it('잠긴 메시지는 모자이크로 가리고, 꾹 눌러도 메뉴가 뜨지 않는다', async () => {
    mockHookState.messages = [locked({ messageId: 'm-l1', timestamp: T0 })];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    expect(view.getByTestId('normal-e2ee-locked-m-l1')).toBeTruthy();
    expect(view.queryByText('최신 앱에서 볼 수 있는 메시지')).toBeNull();
    await act(async () => {
      fireEvent(view.getByTestId('normal-e2ee-bubble-m-l1'), 'longPress');
    });
    expect(view.queryByTestId('normal-msg-action-comment')).toBeNull();
  });

  it('깨진 봉투는 안내 한 줄로 보인다', async () => {
    mockHookState.messages = [
      message({
        messageId: 'm-b1',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: '',
        protectedAuthor: true,
        sealedBroken: true,
        timestamp: T0,
      }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    expect(view.getByTestId('normal-e2ee-broken-m-b1')).toBeTruthy();
  });

  it("가장 늦은 수정본이 잠기면 원본을 가리고 '수정됨' — 옛 글은 보이지 않는다", async () => {
    mockHookState.messages = [
      message({
        messageId: 'm-o',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: '옛 글',
        timestamp: T0,
      }),
      locked({ messageId: 'm-e', sealedKind: 'edit', sealedTargetId: 'm-o', timestamp: T0 + 1000 }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    expect(view.queryByTestId('normal-e2ee-bubble-m-e')).toBeNull();
    const bubble = within(view.getByTestId('normal-e2ee-bubble-m-o'));
    expect(bubble.queryByText('옛 글')).toBeNull();
    expect(bubble.getByText('Edited')).toBeTruthy();
    expect(view.getByTestId('normal-e2ee-locked-m-o')).toBeTruthy();
  });

  it("잠긴 댓글은 원래 메시지 아래 '댓글 N' 에 모이고, 댓글 화면에서도 가려진다", async () => {
    mockHookState.messages = [
      message({ messageId: 'm-p', senderId: 'alice', bodyText: '내 글', timestamp: T0 }),
      locked({
        messageId: 'm-c',
        sealedKind: 'comment',
        sealedTargetId: 'm-p',
        timestamp: T0 + 1000,
      }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    expect(view.queryByTestId('normal-e2ee-bubble-m-c')).toBeNull();
    const chip = view.getByTestId('normal-e2ee-comments-m-p');
    expect(within(chip).getByText('💬 1')).toBeTruthy();
    await act(async () => {
      fireEvent.press(chip);
    });
    expect(view.getByTestId('comment-m-c-locked')).toBeTruthy();
  });

  it('보호된 작성자의 열린 글에 댓글을 달면 인용 스냅샷은 가려진 메시지 — 그 글이 내 댓글에 남지 않는다', async () => {
    mockHookState.messages = [
      message({
        messageId: 'm-q3',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: '밥의 보호된 글',
        protectedAuthor: true,
        sealedKind: 'msg',
        sealedTargetId: '',
      }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await act(async () => {
      fireEvent(view.getByTestId('normal-e2ee-bubble-m-q3'), 'longPress');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-msg-action-comment'));
    });
    await waitFor(() => expect(view.getByTestId('comment-sheet-input')).toBeTruthy());
    await act(async () => {
      fireEvent.changeText(view.getByTestId('comment-sheet-input'), '좋아');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('comment-sheet-send'));
    });
    const wire = (mockHookState.sendMessage as jest.Mock).mock.calls[0][0] as string;
    expect(wire).not.toContain('밥의 보호된 글');
    expect(decodeReplyBodyText(wire)?.quote.snippet).toBe('가려진 메시지');
    expect(decodeCommentBodyText(wire)).toEqual({ parentId: 'm-q3', text: '좋아' });
  });
});

describe('NormalE2eeChatThread — 일반 채팅 모듈 보호 · 검토 반영 (2026-11-01)', () => {
  const T0 = Date.UTC(2026, 5, 24, 10, 30, 1);

  it('평문 원본에 보호된 수정본이 접히면, 그 원본에 단 댓글의 스냅샷도 가려진 메시지', async () => {
    mockHookState.messages = [
      message({
        messageId: 'm-po',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: '평문 원본',
        timestamp: T0,
      }),
      message({
        messageId: 'm-pe',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: encodeEditBodyText({ messageId: 'm-po', senderId: 'bob' }, '', '보호된 수정 글'),
        protectedAuthor: true,
        sealedKind: 'edit',
        sealedTargetId: 'm-po',
        timestamp: T0 + 1000,
      }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    expect(
      within(view.getByTestId('normal-e2ee-bubble-m-po')).getByText('보호된 수정 글'),
    ).toBeTruthy();
    await act(async () => {
      fireEvent(view.getByTestId('normal-e2ee-bubble-m-po'), 'longPress');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-msg-action-comment'));
    });
    await waitFor(() => expect(view.getByTestId('comment-sheet-input')).toBeTruthy());
    await act(async () => {
      fireEvent.changeText(view.getByTestId('comment-sheet-input'), '응');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('comment-sheet-send'));
    });
    const wire = (mockHookState.sendMessage as jest.Mock).mock.calls[0][0] as string;
    expect(wire).not.toContain('보호된 수정 글');
    expect(decodeReplyBodyText(wire)?.quote.snippet).toBe('가려진 메시지');
  });

  it("원본도 수정본도 잠겨 있어도 '수정됨' 을 단다", async () => {
    const lockedRow = (over: Partial<NormalMessage>) =>
      message({
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: '',
        lockedByAuthorId: 'bob',
        protectedAuthor: true,
        ...over,
      });
    mockHookState.messages = [
      lockedRow({ messageId: 'm-lo', sealedKind: 'msg', sealedTargetId: '', timestamp: T0 }),
      lockedRow({
        messageId: 'm-le',
        sealedKind: 'edit',
        sealedTargetId: 'm-lo',
        timestamp: T0 + 1000,
      }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    expect(view.queryByTestId('normal-e2ee-bubble-m-le')).toBeNull();
    expect(within(view.getByTestId('normal-e2ee-bubble-m-lo')).getByText('Edited')).toBeTruthy();
  });

  it('깨진 수정본은 흐름에 따로 뜨지 않는다', async () => {
    mockHookState.messages = [
      message({
        messageId: 'm-bo',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: '원본',
        timestamp: T0,
      }),
      message({
        messageId: 'm-be',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: '',
        protectedAuthor: true,
        sealedBroken: true,
        sealedKind: 'edit',
        sealedTargetId: 'm-bo',
        timestamp: T0 + 1000,
      }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    expect(view.queryByTestId('normal-e2ee-broken-m-be')).toBeNull();
    expect(within(view.getByTestId('normal-e2ee-bubble-m-bo')).getByText('원본')).toBeTruthy();
  });

  it("'눌러서 보기' 방에서도 깨진 봉투 안내는 말풍선 안에 보인다", async () => {
    mockPolicy.tapToRevealEnabled = true;
    mockHookState.messages = [
      message({
        messageId: 'm-bt',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: '',
        protectedAuthor: true,
        sealedBroken: true,
        timestamp: T0,
      }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    expect(view.getByTestId('normal-e2ee-broken-m-bt')).toBeTruthy();
  });

  it("잠긴 메시지의 '댓글 N' 으로 연 댓글 화면은 입력을 막는다", async () => {
    mockHookState.messages = [
      message({
        messageId: 'm-lp',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: '',
        lockedByAuthorId: 'bob',
        protectedAuthor: true,
        sealedKind: 'msg',
        sealedTargetId: '',
        timestamp: T0,
      }),
      message({
        messageId: 'm-lc',
        senderId: 'alice',
        bodyText: encodeCommentBodyText(
          { messageId: 'm-lp', senderId: 'bob' },
          '가려진 메시지',
          '전에 단 댓글',
        ),
        timestamp: T0 + 1000,
      }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-e2ee-comments-m-lp'));
    });
    expect(view.getByTestId('comment-sheet-disabled')).toBeTruthy();
    expect(view.queryByTestId('comment-sheet-input')).toBeNull();
  });
});

describe('NormalE2eeChatThread — 일반 채팅 모듈 보호 · 키 요청 (2026-11-01)', () => {});

describe('NormalE2eeChatThread — 일반 채팅 모듈 보호 · 대용량 동영상 포스터 (2026-11-01)', () => {
  const videoBody = encodeMediaRefPayload({
    type: 'video',
    mime: 'video/mp4',
    name: 'clip.mp4',
    size: 50_000_000,
    mediaId: 'media-1',
    fileKey: new Uint8Array(32),
    chunkSize: 1024,
    chunkCount: 1,
    durationMs: 14_000,
    preview: { bytes: new Uint8Array([1, 2, 3]), format: 'thumbhash', width: 16, height: 9 },
  });

  it('보호된 작성자의 대용량 동영상 포스터는 디스크 캐시 없이 그린다 · 보통은 예전 그대로', async () => {
    mockHookState.messages = [
      message({
        messageId: 'm-v1',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: videoBody,
        protectedAuthor: true,
        sealedKind: 'msg',
        sealedTargetId: '',
        timestamp: 1_000,
      }),
      message({
        messageId: 'm-v2',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: videoBody,
        timestamp: 2_000,
      }),
    ];
    // 이 스위트의 expo-image 는 껍데기라 넘긴 props 가 보이지 않는다 — 포스터가 고른 소스 · 캐시 정책을 본다.
    const sourceProps = jest.spyOn(mediaImageSource, 'mediaImageSourceProps');
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    expect(view.getAllByTestId('large-video-poster')).toHaveLength(2);
    const ephemeralFlags = sourceProps.mock.calls.map((c) => c[2]);
    expect(ephemeralFlags).toContain(true);
    expect(ephemeralFlags).toContain(false);
    sourceProps.mockRestore();
  });
});

describe('NormalE2eeChatThread — 일반 채팅 모듈 보호 · 사라지는 메시지 · 읽음 (2026-11-01)', () => {
  it('가린 방에서 모듈 없이 보냈다는 안내를 1:1 대화 맨 아래에 한 줄 그린다 — 모듈이 붙으면 거둔다 (2026-11-03)', async () => {
    mockHookState.messages = [
      message({ messageId: 'm-n1', senderId: 'me', bodyText: '보냄', timestamp: 5_000 }),
    ];
    useModuleGateRoomStore.setState({ allOn: false, overrides: { [ROOM]: true }, hydrated: true });
    useSecretModuleStore.setState({ phase: 'idle' });
    noteGatedSendWithoutModule(ROOM);
    try {
      const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
      expect(
        view.getByText("Your module isn't connected, so others see your messages here hidden."),
      ).toBeTruthy();
      await act(async () => {
        useSecretModuleStore.setState({ phase: 'ready' });
      });
      expect(view.queryByTestId('module-gate-notice')).toBeNull();
    } finally {
      useSecretModuleStore.setState({ phase: 'idle' });
      useModuleGateRoomStore.setState({ allOn: false, overrides: {}, hydrated: false });
      __resetModuleGateNotice();
    }
  });

  it('가린 글 · 깨진 글의 공감 칩은 눌리지 않는 표시만 — 보이는 글의 칩은 그대로 누를 수 있다 (2026-11-02)', async () => {
    useMessageReactionsStore.setState((st) => ({
      byMessageId: new Map([
        ['m-c1', { carol: 'heart' }],
        ['m-c2', { carol: 'eyes' }],
        ['m-c3', { carol: 'grin' }],
      ]),
      version: st.version + 1,
    }));
    mockHookState.messages = [
      message({
        messageId: 'm-c1',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: '',
        lockedByAuthorId: 'bob',
        protectedAuthor: true,
        sealedKind: 'msg',
        sealedTargetId: '',
        timestamp: 1_000,
      }),
      message({
        messageId: 'm-c2',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: '',
        sealedBroken: true,
        timestamp: 2_000,
      }),
      message({
        messageId: 'm-c3',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: '보이는 글',
        timestamp: 3_000,
      }),
    ];
    try {
      const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
      expect(view.getByTestId('reaction-chip-heart').props.accessibilityRole).toBe('text');
      expect(view.getByTestId('reaction-chip-eyes').props.accessibilityRole).toBe('text');
      expect(view.getByTestId('reaction-chip-grin').props.accessibilityRole).toBe('button');
    } finally {
      useMessageReactionsStore.setState((st) => ({
        byMessageId: new Map(),
        version: st.version + 1,
      }));
    }
  });

  it('잠긴 메시지는 사라지는 타이머를 걸지 않고, 읽음 커서는 그 앞에서 멈춘다', async () => {
    mockReadReceiptsArgs.length = 0;
    mockHookState.messages = [
      message({
        messageId: 'm-r1',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: '먼저',
        timestamp: 1_000,
      }),
      message({
        messageId: 'm-r2',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: '',
        lockedByAuthorId: 'bob',
        protectedAuthor: true,
        sealedKind: 'msg',
        sealedTargetId: '',
        timestamp: 2_000,
      }),
      message({
        messageId: 'm-r3',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: '나중',
        timestamp: 3_000,
      }),
    ];
    // 화면에 없는 메시지(쪽을 읽는 중 · 위로 밀려남)도 기다리고 있다 — 저장소로 확인할 수 없으면 세지 않는다.
    mockTtlSchedule.pendingTtlMessageIds.mockReturnValue(['m-r1', 'm-r2', 'm-far']);
    await render(<NormalE2eeChatThread conversationId={ROOM} />);
    const started = mockTtlSchedule.startTtlForMessage.mock.calls.map((c) => c[1]);
    expect(started).toContain('m-r1');
    expect(started).not.toContain('m-r2');
    expect(started).not.toContain('m-far');
    expect(mockReadReceiptsArgs.at(-1)?.latestSeenTs).toBe(1_999);
  });

  it('방이 안 보이면(다른 화면을 띄움) 사라지는 타이머를 걸지 않고 커서도 올리지 않는다 — 보이면 시작', async () => {
    mockReadReceiptsArgs.length = 0;
    mockHookState.messages = [
      message({
        messageId: 'm-f1',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: '열린 글',
        timestamp: 1_000,
      }),
    ];
    mockTtlSchedule.pendingTtlMessageIds.mockReturnValue(['m-f1']);
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} focused={false} />);
    expect(mockTtlSchedule.startTtlForMessage).not.toHaveBeenCalled();
    expect(mockReadReceiptsArgs.at(-1)?.latestSeenTs).toBe(0);
    await view.rerender(<NormalE2eeChatThread conversationId={ROOM} focused />);
    expect(mockTtlSchedule.startTtlForMessage.mock.calls.map((c) => c[1])).toEqual(['m-f1']);
    expect(mockReadReceiptsArgs.at(-1)?.latestSeenTs).toBe(1_000);
  });

  it('잠긴 수정본이 가린 평문 원본도 타이머 · 읽음 커서를 막는다 (재현)', async () => {
    mockReadReceiptsArgs.length = 0;
    mockHookState.messages = [
      message({
        messageId: 'm-o',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: '평문 원본',
        timestamp: 100,
      }),
      message({
        messageId: 'm-e',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: '',
        lockedByAuthorId: 'bob',
        protectedAuthor: true,
        sealedKind: 'edit',
        sealedTargetId: 'm-o',
        timestamp: 200,
      }),
      message({
        messageId: 'm-n',
        senderId: 'bob',
        senderLabel: 'Bob',
        bodyText: '나중',
        timestamp: 300,
      }),
    ];
    mockTtlSchedule.pendingTtlMessageIds.mockReturnValue(['m-o', 'm-n']);
    await render(<NormalE2eeChatThread conversationId={ROOM} />);
    const started = mockTtlSchedule.startTtlForMessage.mock.calls.map((c) => c[1]);
    expect(started).toEqual(['m-n']);
    expect(mockReadReceiptsArgs.at(-1)?.latestSeenTs).toBe(99);
  });
});

describe('라임이 — 일반 보호로 가린 글은 읽지 않는다 (`limeReadableMessages`)', () => {
  const { limeReadableMessages } =
    require('@/features/chats/components/normal-chat-thread-e2ee') as typeof import('@/features/chats/components/normal-chat-thread-e2ee');

  it('잠김 · 깨짐(말풍선이 가리는 조건)이면 본문을 null 로 — 열린 보호 글 · 보통 글은 그대로', () => {
    const rows = [
      message({
        messageId: 'm-open',
        senderId: 'bob',
        bodyText: '내일 3시 강남',
        protectedAuthor: true,
      }),
      // 본문이 남아 있어도 가린 글이면 라임이에게는 없는 글이다.
      message({
        messageId: 'm-locked',
        senderId: 'bob',
        bodyText: '모듈 없을 때 온 글',
        lockedByAuthorId: 'bob',
        protectedAuthor: true,
      }),
      message({
        messageId: 'm-broken',
        senderId: 'bob',
        bodyText: '',
        protectedAuthor: true,
        sealedBroken: true,
      }),
      message({ messageId: 'm-plain', senderId: 'alice', bodyText: '좋아' }),
    ];
    expect(limeReadableMessages(rows).map((m) => [m.messageId, m.bodyText])).toEqual([
      ['m-open', '내일 3시 강남'],
      ['m-locked', null],
      ['m-broken', null],
      ['m-plain', '좋아'],
    ]);
  });

  it('가린 글이 없으면 같은 배열 — 라임이 쪽 메모가 깨지지 않게', () => {
    const rows = [
      message({ messageId: 'm-1' }),
      message({ messageId: 'm-2', senderId: 'bob', protectedAuthor: true }),
    ];
    expect(limeReadableMessages(rows)).toBe(rows);
  });

  it('스레드는 가린 글을 본문 없이 넘긴다 — 잠긴 수정본이 가린 평문 원본도', async () => {
    mockLimeMessages.length = 0;
    mockHookState.messages = [
      message({ messageId: 'm-o', senderId: 'bob', bodyText: '평문 원본', timestamp: 100 }),
      message({
        messageId: 'm-e',
        senderId: 'bob',
        bodyText: '',
        lockedByAuthorId: 'bob',
        protectedAuthor: true,
        sealedKind: 'edit',
        sealedTargetId: 'm-o',
        timestamp: 200,
      }),
      message({
        messageId: 'm-locked',
        senderId: 'bob',
        bodyText: '모듈 없을 때 온 글',
        lockedByAuthorId: 'bob',
        protectedAuthor: true,
        sealedKind: 'msg',
        timestamp: 300,
      }),
      message({
        messageId: 'm-open',
        senderId: 'bob',
        bodyText: '내일 3시 강남',
        protectedAuthor: true,
        timestamp: 400,
      }),
    ];
    await render(<NormalE2eeChatThread conversationId={ROOM} />);
    await waitFor(() => expect(mockLimeMessages.length).toBeGreaterThan(0));
    const seen = new Map((mockLimeMessages.at(-1) ?? []).map((m) => [m.messageId, m.bodyText]));
    expect(seen.get('m-o')).toBeNull();
    expect(seen.get('m-locked')).toBeNull();
    expect(seen.get('m-open')).toBe('내일 3시 강남');
    // 수정본 줄은 원본에 접혀 목록에 없다.
    expect(seen.has('m-e')).toBe(false);
  });
});

describe('일반 1:1 캐릭터 모션 연결', () => {
  it('실제 스레드는 새 글에만 무대를 올리고 스페이서를 목록 안에 둔다', async () => {
    jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(false);
    const room = 'motion-thread-integration';
    const now = Date.now();
    useMotionStore.setState({ enabled: true, rooms: {} });
    mockHookState.messages = [
      message({
        messageId: 'motion-old',
        senderId: 'bob',
        bodyText: '안녕',
        timestamp: now - 1000,
      }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={room} peer="bob" />);
    expect(view.queryByTestId('pixel-motion-stage', { includeHiddenElements: true })).toBeNull();
    expect(view.queryByTestId('bubble-motion-word')).toBeNull();
    expect(view.getByTestId('pixel-motion-spacer')).toBeTruthy();
    mockHookState.messages = [
      ...mockHookState.messages,
      message({ messageId: 'motion-new', senderId: 'bob', bodyText: '안녕!', timestamp: now }),
    ];
    await view.rerender(<NormalE2eeChatThread conversationId={room} peer="bob" />);
    expect(view.getByTestId('pixel-motion-stage', { includeHiddenElements: true })).toBeTruthy();
    expect(view.getByTestId('bubble-motion-word')).toHaveTextContent('안녕');
    const state = useMotionStore.getState().rooms[motionRoomKey('alice', room)];
    expect(state?.playing?.sceneId).toBe('wave');
    expect(Object.keys(state?.marks ?? {})).toEqual(['motion-new']);
    await view.unmount();
    expect(useMotionStore.getState().rooms[motionRoomKey('alice', room)]?.playing).toBeNull();
    jest.restoreAllMocks();
  });
});

it('readable protected receive plays once without scrolling, suppresses pull, and loses its underline when veiled', async () => {
  jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(false);
  const pullClaim = jest.spyOn(pullHooks, 'useMessagePullClaim');
  const room = 'protected-motion-receive';
  const key = motionRoomKey('alice', room);
  const now = Date.now();
  useMotionStore.setState({ enabled: true, rooms: {} });
  const old = message({
    messageId: 'f'.repeat(32),
    senderId: room,
    bodyText: 'ordinary',
    timestamp: now - 1000,
  });
  mockHookState.messages = [old];
  const view = await render(<NormalE2eeChatThread conversationId={room} />);
  expect(useMotionStore.getState().rooms[key]?.nearBottom).toBe(true);
  const wireRow = message({
    messageId: '0'.repeat(32),
    senderId: room,
    timestamp: now,
    status: 'delivered',
    bodyText: sealNormalBody({
      authorId: room,
      kind: 'msg',
      targetId: '',
      quoteSenderId: room,
      inner: '안녕!',
    }),
  });
  const opened = presentNormalRow(wireRow, () => true);
  const received = { ...opened.row, ...opened.meta, bodyText: opened.row.bodyText ?? '' };
  expect(received.protectedAuthor).toBe(true);
  pullClaim.mockClear();
  mockHookState.messages = [old, received];
  await view.rerender(<NormalE2eeChatThread conversationId={room} />);
  expect(useMotionStore.getState().rooms[key]?.playing?.sceneId).toBe('wave');
  expect(view.getByTestId('pixel-motion-stage', { includeHiddenElements: true })).toBeTruthy();
  expect(view.getByTestId('bubble-motion-word')).toHaveTextContent('안녕');
  expect(pullClaim).toHaveBeenCalled();
  expect(pullClaim).not.toHaveBeenCalledWith(true);
  const token = useMotionStore.getState().rooms[key]?.playing?.token;
  mockHookState.messages = [old, { ...received, status: 'read' }];
  await view.rerender(<NormalE2eeChatThread conversationId={room} />);
  expect(useMotionStore.getState().rooms[key]?.playing?.token).toBe(token);
  const veiled = presentNormalRow(wireRow, () => false);
  mockHookState.messages = [
    old,
    { ...veiled.row, ...veiled.meta, bodyText: veiled.row.bodyText ?? '' },
  ];
  await view.rerender(<NormalE2eeChatThread conversationId={room} />);
  expect(view.getByTestId(`normal-e2ee-locked-${wireRow.messageId}`)).toBeTruthy();
  expect(view.queryByTestId('bubble-motion-word')).toBeNull();
  expect(view.queryByText('안녕!')).toBeNull();
  expect(view.queryByTestId('pixel-motion-stage', { includeHiddenElements: true })).toBeNull();
  mockHookState.messages = [old, received];
  await view.rerender(<NormalE2eeChatThread conversationId={room} />);
  expect(useMotionStore.getState().rooms[key]?.playing).toBeNull();
  await view.unmount();
  jest.restoreAllMocks();
});
