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
import { Alert, AppState, type AppStateStatus } from 'react-native';

import { useAuthStore } from '@/store/auth-store';
import { useLanguageStore } from '@/features/i18n/language-store';

import { buildFriendCardBody, buildSecretShortcutCardBody } from '@/features/chats/chat-card';
import { useChatDraftStore } from '@/features/chats/chat-draft-store';
import type { NormalMediaMessageBubbleProps } from '@/features/chats/components/normal-media-message-bubble';
import { encodeMediaBodyText } from '@/features/chats/normal-media-body-codec';
import { formatNormalMessageTime } from '@/features/chats/normal-chat-model';
import {
  InMemoryNormalGroupMessageDao,
  type NormalGroupMessage,
} from '@/features/chats/normal-group-message-db';
import { useNormalGroupStore } from '@/features/chats/normal-group-store-instance';
import { sealNormalBody } from '@/features/chats/normal-sealed-envelope';
import { encodeCommentBodyText } from '@/features/chats/message-comment';
import { encodeEditBodyText } from '@/features/chats/message-edit';
import {
  cancelTtlForConversation,
  pendingTtlMessageIds,
  rememberTtl,
} from '@/features/chats/ttl-schedule';
import { useSystemNoticeStore } from '@/features/chats/system-notice-store';
import { useInviteRequestStore } from '@/features/chats/invite-request-store';
import { applyTypingEvent, useTypingStore } from '@/features/chats/typing';
import { SHARE_ROOM_KIND, type ShareRoomKind } from '@/features/share/share-intake-model';
import { useShareIntakeStore } from '@/features/share/share-intake-store';
import type { UseNormalGroupLive } from '@/features/chats/use-normal-group';
import { encodeMediaRefPayload } from '@/features/media/media-envelope';

/**
 * Phase 1 M9 · B3 — E2EE 그룹 채팅 스레드 렌더/조작 테스트.
 *
 * 파이프라인 훅 (`useNormalGroup`) 만 mock. 나머지 순수 로직은 그대로 사용.
 */

const mockHookState: {
  messages: NormalGroupMessage[];
  members: string[];
  sendMessage: jest.Mock;
  retryMessage: jest.Mock;
  markRead: jest.Mock;
  inviteMember: jest.Mock;
  leaveGroup: jest.Mock;
  sendMediaMessage: jest.Mock;
  sendReady: boolean;
  checkSendChain: jest.Mock;
} = {
  messages: [],
  members: [],
  sendReady: true,
  checkSendChain: jest.fn(async () => true),
  sendMessage: jest.fn(async () => undefined),
  sendMediaMessage: jest.fn(async () => undefined),
  retryMessage: jest.fn(async () => undefined),
  markRead: jest.fn(() => undefined),
  inviteMember: jest.fn(async () => ({ delivered: [] })),
  leaveGroup: jest.fn(async () => undefined),
};

// 롱프레스 액션 메뉴가 '모두에게 삭제' 신호를 쏘느라 react-query mutation 을 쓴다.
// 이 파일의 관심사가 아니고, 그대로 두면 QueryClientProvider 를 끌고 와야 한다 —
// 아래 데이터 훅들과 같은 규율로 mock 한다(QueryClientProvider 를 끌고 오지 않는다).
// 신호 하나하나를 보려고 한 벌만 둔다(2026-10-31 · 수정본 줄 삭제 신호).
const mockPostSignalMutate = jest.fn();
jest.mock('@/api/hooks/useMessages', () => ({
  usePostSignal: () => ({ mutate: mockPostSignalMutate }),
}));

// 받은 '비밀채팅 바로가기' 카드 탭 — 훅은 실제로 라우팅까지 하므로 여기선 표면만
// 갈아 끼우고 **넘어간 인자**를 본다. 이 스위트가 지킬 것은 하나다: 말풍선이
// 봉투가 인증한 발신자(senderId)를 그대로 넘기는가(= 그 사람이 방장인 방으로 간다).
// 소유권 기록 자체의 계약은 `secret-shortcut-ownership.test.ts` 가 본다.
const mockOpenSecretShortcut = jest.fn();
jest.mock('@/features/chats/use-secret-shortcut', () => ({
  useSecretShortcut: () => ({
    open: (...args: unknown[]) => mockOpenSecretShortcut(...args),
    buildCardBody: async () => null,
    pending: false,
  }),
}));

// 미디어 말풍선은 표면만 갈아 끼우고 **넘어간 props 를 기록**한다(비밀 그룹 스위트와
// 같은 조립). 실제 컴포넌트는 마운트 즉시 다운로드 계획을 세우는 무거운 경로라 이
// 스위트의 관심사(스레드 → 말풍선 배선)와 무관하고, 위험한 것은 전달된 계약 그
// 자체다 — `onLongPress` 가 빠지면 내부 Pressable 이 responder 를 삼켜 실기기에서
// 공감/삭제 메뉴를 어떤 경로로도 못 연다(RNTL fireEvent 는 조상으로 거슬러 올라가
// 핸들러를 찾아 주므로, 렌더 후 fireEvent 만으로는 이 회귀를 못 잡는다).
const mockMediaBubbleProps: NormalMediaMessageBubbleProps[] = [];
jest.mock('@/features/chats/components/normal-media-message-bubble', () => ({
  NormalMediaMessageBubble: (props: NormalMediaMessageBubbleProps) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ReactLocal = require('react') as typeof import('react');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { View } = require('react-native') as typeof import('react-native');
    mockMediaBubbleProps.push(props);
    return ReactLocal.createElement(View, { testID: 'media-bubble-stub' });
  },
}));

// 대용량 동영상 카드·카드 말풍선(BubbleBody)은 **실제 컴포넌트를 그대로 렌더하되**
// 넘어간 props 만 기록한다(pass-through 래퍼). 위 미디어 말풍선과 달리 이 둘은 기존
// 테스트가 렌더 결과(본문 텍스트)를 직접 보므로 표면을 비울 수 없다.
const mockLargeVideoBubbleProps: { onLongPress?: () => void }[] = [];
jest.mock('@/features/chats/components/large-video-bubble', () => {
  const actual = jest.requireActual(
    '@/features/chats/components/large-video-bubble',
  ) as typeof import('@/features/chats/components/large-video-bubble');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactLocal = require('react') as typeof import('react');
  return {
    ...actual,
    LargeVideoBubble: (props: Parameters<(typeof actual)['LargeVideoBubble']>[0]) => {
      mockLargeVideoBubbleProps.push(props);
      return ReactLocal.createElement(actual.LargeVideoBubble, props);
    },
  };
});

const mockBubbleBodyProps: { onLongPress?: () => void }[] = [];
jest.mock('@/features/chats/components/bubble-body', () => {
  const actual = jest.requireActual(
    '@/features/chats/components/bubble-body',
  ) as typeof import('@/features/chats/components/bubble-body');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactLocal = require('react') as typeof import('react');
  return {
    ...actual,
    BubbleBody: (props: Parameters<(typeof actual)['BubbleBody']>[0]) => {
      mockBubbleBodyProps.push(props);
      return ReactLocal.createElement(actual.BubbleBody, props);
    },
  };
});

// 초대 모달(`FriendCardModal`)이 쓰는 친구 목록. 이것도 useQuery 다.
const mockFriends = [
  {
    user_id: 'uid-carol',
    username: 'carol',
    nickname: '캐롤',
    is_favorite: false,
    is_online: false,
  },
];
jest.mock('@/api/hooks/useFriends', () => ({
  useFriends: () => ({ data: mockFriends }),
  useSentFriendRequests: () => ({ data: mockSent.current }),
}));
// 내가 보낸 줄 — `following` 이면 한쪽으로 추가한 사람이다.
const mockSent: { current: unknown[] } = { current: [] };
// 서버가 아는 기능(`GET /me` 의 `features`) — 칸이 없으면 옛 서버다.
const mockFeatures: { current: string[] | undefined } = { current: undefined };
jest.mock('@/api/hooks/useProfile', () => ({
  useMe: () => ({ data: { features: mockFeatures.current } }),
}));

// Alert 는 초대 결과(성공·부분 실패·실패)를 사용자에게 알리는 유일한 통로다 —
// 눌러도 아무 일이 없는 것과 구분하려면 호출 인자를 직접 봐야 한다.
const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);

// 단계별 실패 문구를 보려면 **진짜** 에러 타입이 필요하다 — 화면이 `instanceof` 로
// 분기하므로 흉내낸 객체로는 기본 문구만 타서 아무것도 검증하지 못한다.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { NormalGroupInviteError } = require('@/features/chats/normal-group-lifecycle-client') as {
  NormalGroupInviteError: new (
    stage: 'not-ready' | 'server-invite' | 'key-distribution',
    groupId: string,
    inviteeId: string,
    underlying: unknown,
  ) => Error;
};

// 메시지별 공감 — 가린 글의 공감 칩 테스트가 채운다.
const mockReactionsByMessage: Record<string, Record<string, string>> = {};
const mockToggleReaction = jest.fn();
jest.mock('@/features/chats/use-message-reactions', () => ({
  useReactionsFor: (messageId: string) => mockReactionsByMessage[messageId] ?? {},
  useToggleReaction: () => jest.fn(),
  useReactionToggler: () => mockToggleReaction,
}));

// 아바타 리졸버는 친구 목록 쿼리를 탄다 — 이 스위트는 스레드 렌더/조작만 보므로
// 같은 규율로 mock 한다.
// 조회에 넘어온 키를 기록해 둔다 — 닉네임을 그리게 되면서 아바타 조회 키까지 닉네임으로
// 바꿔 버리기 쉬운데(리졸버는 username 으로 찾으므로 그러면 전원이 이니셜 폴백이 된다),
// 그 실수를 아래 테스트가 잡는다.
const mockAvatarLookups: string[] = [];
jest.mock('@/features/friends/use-avatar-resolver', () => ({
  useAvatarResolver: () => (username: string) => {
    mockAvatarLookups.push(username);
    return null;
  },
}));

// 발신자 이름(닉네임) 리졸버도 친구 목록 쿼리(React Query)를 탄다 — 같은 규율로 mock.
// 'bob' 만 닉네임이 있는 상태로 두어, 닉네임이 있으면 닉네임 · 없으면 username 그대로인
// 두 갈래를 한 스위트에서 같이 고정한다.
// ⚠️ 두 export 를 **모두** 넣어야 한다. 스레드는 이제 방 멤버 명부를 얹은
// `useRoomDisplayName` 을 쓰는데, 팩토리에 하나만 있으면
// `useRoomDisplayName is not a function` 으로 스위트가 통째로 죽는다.
jest.mock('@/features/friends/use-display-name', () => ({
  useDisplayName: () => (username: string) => (username === 'bob' ? '밥형' : username),
  useRoomDisplayName: () => (username: string) => (username === 'bob' ? '밥형' : username),
}));

// 인라인 미디어 업로드 훅 — 실제 봉인/업로드(네트워크·crypto)를 태우지 않는다.
// 픽커가 준 파일명을 그대로 되돌려 준다(실제 훅과 같은 계약) — 작은 동영상 경로가
// 파일명을 실어 보내는지 여기서 확인할 수 있다.
const mockSendMedia = jest.fn(async (picked: { fileName?: string }) => ({
  mediaBody: { originalSize: 1 },
  ciphertextSize: 1,
  messageId: new Uint8Array(16),
  ...(picked.fileName !== undefined && { fileName: picked.fileName }),
}));
jest.mock('@/features/chats/use-normal-media-send', () => ({
  useNormalMediaSend: () => ({
    // 화면이 파일을 읽기 전에 진행률 자리를 잡는다 — 실제 훅과 같은 계약.
    beginPreflight: jest.fn(),
    cancelPreflight: jest.fn(),
    uploading: false,
    error: null,
    readLastError: () => null,
    sendMedia: (picked: { fileName?: string }) => mockSendMedia(picked),
  }),
}));

// 대용량 동영상 훅 — 진행률만 시나리오별로 바꿔 끼운다(청크 암호화·업로드는 자기
// 테스트가 따로 고정한다).
const mockLargeVideo: {
  progress: { phase: string; fraction: number } | null;
  prepareLargeVideo: jest.Mock;
} = {
  progress: null,
  prepareLargeVideo: jest.fn(async () => null),
};
jest.mock('@/features/chats/use-normal-large-video-send', () => ({
  useNormalLargeVideoSend: () => ({
    progress: mockLargeVideo.progress,
    error: null,
    failureReason: null,
    readFailureReason: () => null,
    prepareLargeVideo: mockLargeVideo.prepareLargeVideo,
  }),
}));

// 동영상 픽커만 갈아 끼운다 — 나머지 픽커(사진·문서)와 `MediaPickerTooLarge` 같은
// 실제 클래스는 그대로 둬야 스레드의 instanceof 분기가 진짜 타입으로 풀린다.
const mockPickNormalVideoRef = jest.fn(async () => null as unknown);
jest.mock('@/features/media/normal-media-picker', () => {
  const actual = jest.requireActual('@/features/media/normal-media-picker');
  return {
    ...actual,
    pickNormalVideoRefs: async () => {
      const picked = await mockPickNormalVideoRef();
      return picked === null ? [] : [picked];
    },
  };
});
jest.mock('@/features/media/read-picked-bytes', () => ({
  readPickedBytes: async () => new Uint8Array([1, 2, 3]),
}));

// 읽음 영수증 훅은 시그널 mutation(React Query)을 탄다. 이 스위트는 렌더/전송/재시도만
// 보므로 다른 데이터 훅과 같은 규율로 mock 한다 — 커서 로직 자체는
// read-receipts.test.ts 가 순수 함수로 고정한다.
// 안읽음 인원은 기본 0 — 말풍선마다 배지가 서는지 보는 테스트만 바꿔 끼운다.
const mockUnread: { of: (m: NormalGroupMessage) => number } = { of: () => 0 };
jest.mock('@/features/chats/use-read-receipts', () => ({
  useReadReceipts: () => (m: NormalGroupMessage) => mockUnread.of(m),
  latestTimestamp: () => 0,
  peerMessagesOf: () => [],
}));

// 방 정책은 React Query 를 탄다. 이 스위트는 렌더/전송/재시도만 보므로 다른 데이터
// 훅과 같은 규율로 mock 한다 — 정책 소비 자체는 room-policy 테스트가 고정한다.
// 값은 테스트가 바꿀 수 있게 열어 둔다: 방 설정을 **도중에** 바꿨을 때 전송이 최신
// 값을 쓰는지(낡은 클로저를 붙들지 않는지)를 봐야 하기 때문이다.
const mockPolicy = {
  disappearAfterSec: 0,
  readReceiptEnabled: true,
  tapToRevealEnabled: false,
  blockDownload: false,
  screenLockRequired: false,
};
jest.mock('@/features/chats/use-room-policy', () => ({
  // ⚠️ 매 렌더 **새 객체**를 돌려준다(실제 훅도 쿼리 결과가 바뀌면 새 객체다). 같은
  // 객체를 계속 돌려주면 낡은 클로저가 그 객체를 붙들고 있어도 필드를 나중에 읽어
  // 최신값이 잡히고, 의존성 배열 누락 테스트가 통과해 버린다(실제로 그렇게 헛돌았다).
  useRoomPolicy: () => ({ ...mockPolicy }),
}));

// 헤더 제목은 대화 목록 요약에서 나온다(방 이름이 없으면 참여자 이름으로 폴백 —
// 목록 화면과 같은 순수 함수를 쓴다). 실제 훅은 React Query 라 provider 를 요구하므로
// 다른 데이터 훅과 같은 규율로 mock 한다.
// 공지 바도 같은 요약에서 나온다 — 테스트가 `notice` 를 바꿔 끼울 수 있게 열어 둔다.
const mockSummary: { notice?: string | null; member_count?: number } = {};
jest.mock('@/api/hooks/useConversations', () => ({
  useConversationList: () => ({
    list: [
      {
        conversation_id: 'grp-a',
        type: 'group',
        title: '점심팟',
        participant_user_ids: ['alice', 'bob'],
        unread_count: 0,
        notice: mockSummary.notice ?? null,
        ...(mockSummary.member_count !== undefined && { member_count: mockSummary.member_count }),
      },
    ],
  }),
}));

// 사라지는 메시지 훅은 시그널 mutation(React Query)을 탄다. 이 스위트는 렌더/전송/재시도만
// 보므로 다른 데이터 훅과 같은 규율로 mock 한다 — 동작 자체는 disappearing-messages 테스트가
// 고정한다. 수정본에 거는 원본의 남은 시간은 테스트가 정한다(`mockRemainingSec` · 2026-10-31).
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

jest.mock('@/features/chats/use-normal-group', () => ({
  useNormalGroup: (_id: string): UseNormalGroupLive => ({
    messages: mockHookState.messages,
    members: mockHookState.members,
    sendMessage: mockHookState.sendMessage,
    sendMediaMessage: mockHookState.sendMediaMessage,
    retryMessage: mockHookState.retryMessage,
    markRead: mockHookState.markRead,
    sendReady: mockHookState.sendReady,
    checkSendChain: mockHookState.checkSendChain,
    inviteMember: mockHookState.inviteMember,
    leaveGroup: mockHookState.leaveGroup,
  }),
}));

// 라임이 — 스레드가 넘기는 목록만 적어 두고 훅은 그대로 돌린다(일반 보호로 가린 글이 본문 없이 가는지 본다).
const mockLimeMessages: { messageId: string; bodyText: string | null }[][] = [];
jest.mock('@/features/assistant/companion/use-lime-room', () => {
  const actual = jest.requireActual('@/features/assistant/companion/use-lime-room');
  return {
    ...actual,
    useLimeRoom: (args: { messages: { messageId: string; bodyText: string | null }[] }) => {
      mockLimeMessages.push(args.messages);
      return actual.useLimeRoom(args);
    },
  };
});

const { NormalGroupThreadE2ee } =
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@/features/chats/components/normal-group-thread-e2ee') as {
    NormalGroupThreadE2ee: (props: { conversationId: string }) => ReactElement;
  };

function message(over: Partial<NormalGroupMessage>): NormalGroupMessage {
  return {
    messageId: 'gm-1',
    groupId: 'grp-a',
    senderId: 'alice',
    bodyText: 'hi',
    timestamp: Date.UTC(2026, 5, 24, 10, 30),
    status: 'sent',
    ...over,
  };
}

const ROOM = 'grp-a';

beforeEach(() => {
  mockHookState.messages = [];
  mockHookState.members = ['alice', 'bob'];
  mockHookState.sendMessage.mockClear();
  mockHookState.sendMediaMessage.mockClear();
  mockHookState.retryMessage.mockClear();
  mockHookState.markRead.mockClear();
  mockHookState.inviteMember.mockClear();
  mockHookState.leaveGroup.mockClear();
  mockHookState.sendReady = true;
  mockHookState.checkSendChain.mockReset().mockResolvedValue(true);
  useShareIntakeStore.getState().reset();
  mockDisappearOnSend.mockClear();
  mockRemainingSec.clear();
  mockPostSignalMutate.mockClear();
  mockSendMedia.mockClear();
  mockPickNormalVideoRef.mockClear();
  mockAvatarLookups.length = 0;
  mockMediaBubbleProps.length = 0;
  mockLargeVideoBubbleProps.length = 0;
  mockBubbleBodyProps.length = 0;
  mockOpenSecretShortcut.mockClear();
  alertSpy.mockClear();
  // 입력창 임시 저장은 앱 전역이라, 앞 테스트가 보내지 않고 남긴 글이 다음 테스트로 넘어온다.
  useChatDraftStore.getState().clearAll();
  mockPolicy.disappearAfterSec = 0;
  mockSummary.notice = null;
  mockLargeVideo.progress = null;
  mockUnread.of = () => 0;
  useAuthStore.setState({ username: 'alice', nickname: 'Alice' });
});

afterEach(() => {
  cleanup();
});

describe('NormalGroupThreadE2ee · rendering', () => {
  it('renders each message from the hook', async () => {
    mockHookState.messages = [
      message({ messageId: 'gm-1', senderId: 'alice', bodyText: 'from me' }),
      message({ messageId: 'gm-2', senderId: 'bob', bodyText: 'from peer' }),
    ];
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    expect(view.queryByText('from me')).not.toBeNull();
    expect(view.queryByText('from peer')).not.toBeNull();
    // 라벨과 아바타 이니셜이 둘 다 표시 이름을 쓰므로 여러 개가 잡힌다(queryAllByText).
    expect(view.queryAllByText('밥형').length).toBeGreaterThan(0); // sender label (닉네임).
  });

  it('runs markRead on mount', async () => {
    mockHookState.messages = [message({ senderId: 'bob' })];
    await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    expect(mockHookState.markRead).toHaveBeenCalled();
  });
});

/**
 * 말풍선 묶음 (2026-10-23 · 카톡처럼). 묶음 = 같은 사람 · 같은 날 · 같은 분. 이름 · 아바타는 첫
 * 말풍선, 시각은 마지막 말풍선에만 — 안읽음 인원과 보내는 중 · 실패 상태는 말풍선마다.
 */
describe('NormalGroupThreadE2ee · 말풍선 묶음 (같은 분 끝에만 시각)', () => {
  const T = (second: number) => new Date(2026, 5, 24, 10, 30, second).getTime();
  const LABEL = formatNormalMessageTime(T(0));
  const rowOf = (view: RenderResult, id: string) =>
    within(view.getByTestId(`normal-group-e2ee-bubble-${id}`));

  it('상대 묶음은 이름이 첫 말풍선에만, 시각이 마지막 말풍선에만 붙는다', async () => {
    mockHookState.messages = [
      message({ messageId: 'b-1', senderId: 'bob', bodyText: 'one', timestamp: T(1) }),
      message({ messageId: 'b-2', senderId: 'bob', bodyText: 'two', timestamp: T(20) }),
      message({ messageId: 'b-3', senderId: 'bob', bodyText: 'three', timestamp: T(40) }),
    ];
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);

    expect(rowOf(view, 'b-1').queryAllByText('밥형').length).toBeGreaterThan(0);
    expect(rowOf(view, 'b-2').queryAllByText('밥형')).toHaveLength(0);
    expect(rowOf(view, 'b-3').queryAllByText('밥형')).toHaveLength(0);
    expect(view.getAllByText(LABEL)).toHaveLength(1);
    expect(rowOf(view, 'b-3').getByText(LABEL)).toBeTruthy();
  });

  it('안읽음 인원은 내 것 · 남의 것 모두 말풍선마다 붙는다', async () => {
    mockUnread.of = () => 2;
    mockHookState.messages = [
      message({ messageId: 'b-1', senderId: 'bob', bodyText: 'one', timestamp: T(1) }),
      message({ messageId: 'b-2', senderId: 'bob', bodyText: 'two', timestamp: T(10) }),
      message({ messageId: 'a-1', senderId: 'alice', bodyText: 'three', timestamp: T(20) }),
      message({ messageId: 'a-2', senderId: 'alice', bodyText: 'four', timestamp: T(30) }),
    ];
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);

    for (const id of ['b-1', 'b-2', 'a-1', 'a-2']) {
      expect(rowOf(view, id).queryByTestId('unread-count-2')).not.toBeNull();
    }
    // 시각은 묶음마다 한 번 — 상대 묶음 끝(b-2)과 내 묶음 끝(a-2).
    expect(rowOf(view, 'b-2').getByText(LABEL)).toBeTruthy();
    expect(rowOf(view, 'a-2').getByText(LABEL)).toBeTruthy();
    expect(view.getAllByText(LABEL)).toHaveLength(2);
  });

  it('실패 상태와 재시도는 묶음 끝이 아닌 내 말풍선에도 남는다', async () => {
    mockHookState.messages = [
      message({ messageId: 'a-1', bodyText: 'oops', status: 'failed', timestamp: T(1) }),
      message({ messageId: 'a-2', bodyText: 'ok', timestamp: T(20) }),
    ];
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);

    const failed = rowOf(view, 'a-1');
    expect(failed.queryByText(LABEL)).toBeNull();
    expect(failed.getByText('failed')).toBeTruthy();
    expect(failed.getByTestId('normal-group-e2ee-retry-a-1')).toBeTruthy();
    expect(rowOf(view, 'a-2').getByText(LABEL)).toBeTruthy();
  });
});

describe('NormalGroupThreadE2ee · send', () => {
  it('clears input and calls sendMessage on send press', async () => {
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    const input = view.getByTestId('normal-group-e2ee-input');
    const send = view.getByTestId('normal-group-e2ee-send');
    await act(async () => {
      fireEvent.changeText(input, 'hello group');
    });
    await act(async () => {
      fireEvent.press(send);
    });
    expect(mockHookState.sendMessage).toHaveBeenCalledWith('hello group');
    expect(input.props.value).toBe('');
  });

  it('보내지 않은 글은 방을 나갔다 들어와도 남는다', async () => {
    const first = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    await act(async () => {
      fireEvent.changeText(first.getByTestId('normal-group-e2ee-input'), '쓰다 만 글');
    });
    await first.unmount();

    const second = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    expect(second.getByTestId('normal-group-e2ee-input').props.value).toBe('쓰다 만 글');
  });

  it('보내고 나면 임시 저장도 비운다', async () => {
    const first = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    await act(async () => {
      fireEvent.changeText(first.getByTestId('normal-group-e2ee-input'), 'hello group');
    });
    await act(async () => {
      fireEvent.press(first.getByTestId('normal-group-e2ee-send'));
    });
    await first.unmount();

    const second = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    expect(second.getByTestId('normal-group-e2ee-input').props.value).toBe('');
  });

  it('does not send whitespace-only draft', async () => {
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    await act(async () => {
      fireEvent.changeText(view.getByTestId('normal-group-e2ee-input'), '   ');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-group-e2ee-send'));
    });
    expect(mockHookState.sendMessage).not.toHaveBeenCalled();
  });
});

describe('NormalGroupThreadE2ee · retry', () => {
  it('invokes retryMessage on failed bubble', async () => {
    mockHookState.messages = [
      message({ messageId: 'gm-fail', senderId: 'alice', status: 'failed' }),
    ];
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    const retry = view.getByTestId('normal-group-e2ee-retry-gm-fail');
    await act(async () => {
      fireEvent.press(retry);
    });
    expect(mockHookState.retryMessage).toHaveBeenCalledWith('gm-fail');
  });

  it('no retry chip for non-failed bubble', async () => {
    mockHookState.messages = [message({ messageId: 'gm-ok', status: 'sent' })];
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    expect(view.queryByTestId('normal-group-e2ee-retry-gm-ok')).toBeNull();
  });
});

describe('NormalGroupThreadE2ee · 발신자 이름', () => {
  // 예전엔 말풍선 위에 senderId(계정 아이디)를 그대로 찍었다. 단톡방은 발신자가 여럿이라
  // 이 라벨이 늘 떠 있어서, 화면에도 화면 캡처에도 참여자 전원의 아이디가 드러났다.
  it('아이디가 아니라 닉네임을 라벨에 그린다', async () => {
    mockHookState.messages = [message({ messageId: 'gm-2', senderId: 'bob', bodyText: 'yo' })];
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    expect(view.queryAllByText('밥형').length).toBeGreaterThan(0);
    expect(view.queryByText('bob')).toBeNull();
  });

  // 친구가 아니면 풀 이름이 없다 — 그때는 username 이 그대로 남아야 한다(빈 라벨 금지).
  it('닉네임을 모르는 멤버는 username 을 그대로 쓴다', async () => {
    mockHookState.messages = [message({ messageId: 'gm-3', senderId: 'carol', bodyText: 'yo' })];
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    expect(view.queryAllByText('carol').length).toBeGreaterThan(0);
  });

  // ⚠️ 아바타 리졸버는 username 으로 찾는다. 라벨을 닉네임으로 바꾸면서 조회 키까지
  // 같이 바꾸면 아무도 못 찾아 프로필 사진이 전부 이니셜로 떨어진다 — 조용히 망가지는
  // 종류라 테스트로 묶어 둔다.
  it('아바타는 계속 senderId(username)로 조회한다', async () => {
    mockHookState.messages = [message({ messageId: 'gm-4', senderId: 'bob', bodyText: 'yo' })];
    await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    expect(mockAvatarLookups).toContain('bob');
    expect(mockAvatarLookups).not.toContain('밥형');
  });
});

describe('NormalGroupThreadE2ee · 사라지는 메시지', () => {
  // handleSend 의 의존성 배열에 `policy.disappearAfterSec` 이 빠져 있었다. 이 콜백은
  // 입력 내용이 바뀔 때만 다시 만들어지므로, 설정을 켠 뒤 **입력을 안 건드리고** 보내면
  // 켜기 전 값(0 = 안 사라짐)을 그대로 붙들고 나갔다.
  it('전송 직전에 바뀐 방 설정 값을 쓴다 (낡은 클로저 금지)', async () => {
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    await act(async () => {
      fireEvent.changeText(view.getByTestId('normal-group-e2ee-input'), '사라질 메시지');
    });
    // 여기서 방 설정 시트가 '사라지는 메시지'를 켠 상황 — 입력창은 그대로다.
    mockPolicy.disappearAfterSec = 30;
    await act(async () => {
      view.rerender(<NormalGroupThreadE2ee conversationId={ROOM} />);
    });
    mockHookState.sendMessage.mockResolvedValueOnce('gm-sent');
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-group-e2ee-send'));
    });
    expect(mockDisappearOnSend).toHaveBeenCalledWith('gm-sent', 30);
  });
});

describe('NormalGroupThreadE2ee · 첨부 잠금', () => {
  // `uploading` 은 인라인 업로드 훅의 state 라 청크 경로를 모른다 — 그래서 큰 동영상이
  // 올라가는 몇 분 동안 `+` 가 열려 있었고 전송이 겹쳐 돌 수 있었다.
  it('대용량 동영상 전송 중이면 첨부 버튼이 잠긴다', async () => {
    mockLargeVideo.progress = { phase: 'uploading', fraction: 0.42 };
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    const attach = view.getByTestId('normal-group-e2ee-attach');
    expect(attach.props.accessibilityState.disabled).toBe(true);
    expect(view.queryByTestId('normal-group-e2ee-attach-spinner')).not.toBeNull();
    // 동영상 진행률은 방 안 "보내는 중" 타일 몫 — 입력창 위 띠는 없다 (2026-10-21).
    expect(view.queryByTestId('large-video-progress')).toBeNull();
  });

  it('전송 중이 아니면 첨부 버튼이 열려 있다', async () => {
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    const attach = view.getByTestId('normal-group-e2ee-attach');
    expect(attach.props.accessibilityState.disabled).toBe(false);
    expect(view.queryByTestId('normal-group-e2ee-attach-spinner')).toBeNull();
  });
});

describe('NormalGroupThreadE2ee · 동영상 첨부', () => {
  // 인라인(작은 동영상) 분기만 `fileName` 을 안 실어서, 같은 파일이 크기에 따라 받는 쪽
  // 이름이 남거나(대용량 경로) MIME 추측으로 떨어졌다(인라인 경로).
  it('DRM 미지원 동영상은 기존 암호화 미디어 경로로 보낸다', async () => {
    mockPickNormalVideoRef.mockResolvedValueOnce({
      uri: 'file:///clip.mp4',
      size: 1024,
      mime: 'video/mp4',
      name: 'clip_2026.mp4',
    });
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-group-e2ee-attach'));
    });
    // ⚠️ 시트가 열려 있는 동안 onDismiss 를 집어 둔다 — 닫히면 `Modal` 이 자식을 안
    // 그려서 트리에서 사라진다.
    const dismissSheet = view.getByTestId('attach-sheet-modal').props.onDismiss as () => void;
    await act(async () => {
      fireEvent.press(view.getByTestId('attach-video'));
    });
    // iOS 는 시트가 완전히 닫힌 뒤에 피커를 연다(`useSheetActionLaunch`).
    await act(async () => {
      dismissSheet();
    });
    await waitFor(() => expect(mockPickNormalVideoRef).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(mockSendMedia).toHaveBeenCalledWith(
        expect.objectContaining({ fileName: 'clip_2026.mp4', contentType: 'video/mp4' }),
      ),
    );
    await waitFor(() =>
      expect(mockHookState.sendMediaMessage).toHaveBeenCalledWith(
        expect.objectContaining({ filename: 'clip_2026.mp4' }),
      ),
    );
  });
});

// `GroupNoticeBar` 는 만들어져 있었지만 죽은 평문 스레드에만 붙어 있어서, 살아 있는
// 단톡방에서는 공지를 등록해도 방 안에서 볼 방법이 없었다(방 정보 화면까지 들어가야
// 했는데 그 화면도 지워져 있었다). 반대로 공지가 없을 때 빈 바를 띄우면 메시지
// 영역만 줄어든다 — 두 방향을 함께 못박는다.
describe('NormalGroupThreadE2ee · 공유 받은 사진', () => {
  function requestShare(kind: ShareRoomKind = SHARE_ROOM_KIND.group): void {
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
    store.choose({ batchId: 'batch-1', roomId: ROOM, kind });
  }

  it('내 sender chain 이 있으면 첨부와 같은 길로 보낸다', async () => {
    requestShare();
    await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    await waitFor(() => expect(mockHookState.sendMediaMessage).toHaveBeenCalledTimes(1));
    expect(mockHookState.checkSendChain).toHaveBeenCalled();
    await waitFor(() => expect(useShareIntakeStore.getState().batch).toBeNull());
  });

  it('sender chain 이 아직이면 가져가지 않고 기다린다', async () => {
    mockHookState.checkSendChain.mockResolvedValue(false);
    requestShare();
    await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    await waitFor(() => expect(mockHookState.checkSendChain).toHaveBeenCalled());
    expect(mockHookState.sendMediaMessage).not.toHaveBeenCalled();
    expect(useShareIntakeStore.getState().claimed).toBe(false);
  });

  it('암호 세션이 준비되기 전에는 물어보지도 않는다', async () => {
    mockHookState.sendReady = false;
    requestShare();
    await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    await act(async () => undefined);
    expect(mockHookState.checkSendChain).not.toHaveBeenCalled();
    expect(mockHookState.sendMediaMessage).not.toHaveBeenCalled();
  });

  it('1:1 요청은 가져가지 않는다', async () => {
    requestShare(SHARE_ROOM_KIND.direct);
    await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    await act(async () => undefined);
    expect(mockHookState.sendMediaMessage).not.toHaveBeenCalled();
    expect(useShareIntakeStore.getState().claimed).toBe(false);
  });
});

describe('NormalGroupThreadE2ee · 헤더 제목', () => {
  // 예전엔 '단체 대화' 가 하드코딩이라 어느 단톡방에 들어가도 제목이 똑같았다 —
  // 방을 여러 개 열어 두면 지금 어디에 글을 쓰는지 화면만 보고는 알 수 없었다.
  it('대화 목록 요약의 방 이름을 헤더에 그린다', async () => {
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    expect(view.getByText('점심팟')).toBeTruthy();
    expect(view.queryByText('Group Chat')).toBeNull();
  });
});

describe('NormalGroupThreadE2ee · 수정 · 삭제 보강 (2026-10-31)', () => {
  afterEach(() => {
    useNormalGroupStore.setState({ dao: null, messagesByGroup: new Map() });
  });

  async function editTo(view: RenderResult, text: string, next: string) {
    await act(async () => {
      fireEvent(view.getByText(text), 'longPress');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-group-msg-action-edit'));
    });
    await act(async () => {
      fireEvent.changeText(view.getByTestId('normal-group-msg-action-edit-input'), next);
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-group-msg-action-edit-save'));
    });
  }

  it('수정본은 원격 알림 없이 보내고, 타이머 없는 원본을 고친 수정본에는 타이머를 걸지 않는다', async () => {
    mockPolicy.disappearAfterSec = 30;
    mockHookState.messages = [
      message({ messageId: 'gm-edit', senderId: 'alice', bodyText: '7시' }),
    ];
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    await editTo(view, '7시', '8시');
    expect(mockHookState.sendMessage).toHaveBeenCalledTimes(1);
    expect(mockHookState.sendMessage.mock.calls[0]?.[1]).toEqual({ silent: true });
    expect(mockDisappearOnSend).not.toHaveBeenCalled();
  });

  it('사라지는 원본을 고치면 수정본에 원본이 남은 시간만큼 사라짐을 건다(옛 앱용)', async () => {
    mockPolicy.disappearAfterSec = 30;
    mockRemainingSec.set('gm-edit', 7);
    mockHookState.sendMessage.mockResolvedValueOnce('gm-e-new');
    mockHookState.messages = [
      message({ messageId: 'gm-edit', senderId: 'alice', bodyText: '7시' }),
    ];
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    await editTo(view, '7시', '8시');
    // 방 설정(30초)이 아니라 원본이 남은 7초 — 옛 앱 화면에서도 원본과 같이 사라진다.
    expect(mockDisappearOnSend.mock.calls).toEqual([['gm-e-new', 7]]);
  });

  it('원래 메시지가 없는 댓글은 흐름에 남되 지운 글(인용 사본)은 안 보인다', async () => {
    mockHookState.messages = [
      message({
        messageId: 'gc-orphan',
        senderId: 'bob',
        bodyText: encodeCommentBodyText(
          { messageId: 'gone', senderId: 'alice' },
          '내일 7시 X에서',
          '좋아',
        ),
      }),
    ];
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    const bubble = view.getByTestId('normal-group-e2ee-bubble-gc-orphan');
    expect(within(bubble).getByText('좋아')).toBeTruthy();
    expect(view.queryByText('내일 7시 X에서')).toBeNull();
    expect(within(bubble).getByText('Original message not found')).toBeTruthy();
    // 갈 곳이 없으니 원본으로 가는 버튼도 없다.
    expect(within(bubble).queryByLabelText('Go to the original message')).toBeNull();
  });

  it("모듈 보호로 가린 글은 무늬로 그리고, 길게 누르면 '나에게서 삭제' 만 뜬다 (2026-11-02)", async () => {
    mockHookState.messages = [
      message({
        messageId: 'gm-locked',
        senderId: 'bob',
        bodyText: null,
        lockedByAuthorId: 'bob',
        protectedAuthor: true,
        sealedKind: 'msg',
      }),
    ];
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    const veil = view.getByTestId('normal-group-e2ee-locked-gm-locked');
    await act(async () => {
      fireEvent(veil, 'longPress');
    });
    expect(view.getByTestId('normal-group-msg-action-delete-self')).toBeTruthy();
    expect(view.queryByTestId('normal-group-msg-action-comment')).toBeNull();
    expect(view.queryByText('Reactions')).toBeNull();
  });

  it('가린 글 · 깨진 글의 공감 칩은 눌러도 공감이 달리지 않는다 — 보이는 글은 그대로 (2026-11-02)', async () => {
    mockToggleReaction.mockClear();
    mockReactionsByMessage['gm-locked'] = { carol: 'heart' };
    mockReactionsByMessage['gm-broken'] = { carol: 'eyes' };
    mockReactionsByMessage['gm-open'] = { carol: 'grin' };
    mockHookState.messages = [
      message({
        messageId: 'gm-locked',
        senderId: 'bob',
        bodyText: null,
        lockedByAuthorId: 'bob',
        protectedAuthor: true,
        sealedKind: 'msg',
      }),
      message({ messageId: 'gm-broken', senderId: 'bob', bodyText: null, sealedBroken: true }),
      message({ messageId: 'gm-open', senderId: 'bob', bodyText: '보이는 글' }),
    ];
    try {
      const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
      await act(async () => {
        fireEvent.press(view.getByTestId('reaction-chip-heart'));
        fireEvent.press(view.getByTestId('reaction-chip-eyes'));
      });
      expect(mockToggleReaction).not.toHaveBeenCalled();
      await act(async () => {
        fireEvent.press(view.getByTestId('reaction-chip-grin'));
      });
      expect(mockToggleReaction).toHaveBeenCalledWith('gm-open', 'grin');
    } finally {
      for (const id of ['gm-locked', 'gm-broken', 'gm-open']) delete mockReactionsByMessage[id];
    }
  });

  it('가린 글의 사라지는 타이머는 보일 때까지 시작하지 않는다 — 보이는 글은 연 때부터 센다', async () => {
    rememberTtl(ROOM, 'gm-veiled', 3);
    rememberTtl(ROOM, 'gm-open', 3);
    try {
      mockHookState.messages = [
        message({
          messageId: 'gm-veiled',
          senderId: 'bob',
          bodyText: null,
          lockedByAuthorId: 'bob',
          protectedAuthor: true,
        }),
        message({ messageId: 'gm-open', senderId: 'bob', bodyText: '보임' }),
      ];
      await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
      expect(pendingTtlMessageIds(ROOM)).toContain('gm-veiled');
      expect(pendingTtlMessageIds(ROOM)).not.toContain('gm-open');
    } finally {
      cancelTtlForConversation(ROOM);
    }
  });

  it('화면 밖 대기 3초펑 — 저장소에 없는 메시지는 기록을 정리하고, 보호 글은 남겨 둔다 (2026-11-03)', async () => {
    const dao = new InMemoryNormalGroupMessageDao();
    await dao.open();
    useNormalGroupStore.getState().bind(dao);
    await dao.insertMessage(
      message({
        messageId: 'gm-sealed-far',
        senderId: 'bob',
        bodyText: sealNormalBody({
          authorId: 'bob',
          kind: 'msg',
          targetId: '',
          quoteSenderId: 'bob',
          inner: '안 보여야 함',
        }),
      }),
    );
    rememberTtl(ROOM, 'gm-sealed-far', 3);
    rememberTtl(ROOM, 'gm-gone', 3);
    try {
      mockHookState.messages = [];
      await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
      await waitFor(() => expect(pendingTtlMessageIds(ROOM)).not.toContain('gm-gone'));
      expect(pendingTtlMessageIds(ROOM)).toContain('gm-sealed-far');
    } finally {
      cancelTtlForConversation(ROOM);
      useNormalGroupStore.setState({ dao: null, messagesByGroup: new Map() });
    }
  });

  it("받은 3초펑에도 '댓글' 이 없다 — 껍질 없이 저장돼도 3초펑 예약을 본다", async () => {
    // 받는 쪽 저장 규칙 그대로 — 본문은 껍질을 벗긴 글이고, 타이머는 예약으로만 남는다.
    rememberTtl(ROOM, 'gm-ttl-in', 3);
    try {
      mockHookState.messages = [
        message({ messageId: 'gm-ttl-in', senderId: 'bob', bodyText: '펑' }),
        message({
          messageId: 'gm-ok',
          senderId: 'bob',
          bodyText: '보통',
          timestamp: Date.UTC(2026, 5, 24, 10, 32),
        }),
      ];
      const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
      await act(async () => {
        fireEvent(view.getByText('펑'), 'longPress');
      });
      expect(view.queryByTestId('normal-group-msg-action-comment')).toBeNull();
      await act(async () => {
        fireEvent.press(view.getByTestId('normal-group-msg-action-cancel'));
      });
      await act(async () => {
        fireEvent(view.getByText('보통'), 'longPress');
      });
      expect(view.getByTestId('normal-group-msg-action-comment')).toBeTruthy();
    } finally {
      cancelTtlForConversation(ROOM);
    }
  });

  it('고친 메시지를 모두에게서 지우면 수정본 줄에도 방 축 삭제 신호를 보내고 함께 지운다', async () => {
    const dao = new InMemoryNormalGroupMessageDao();
    await dao.open();
    useNormalGroupStore.getState().bind(dao);
    const mine = message({ messageId: 'gm-mine', senderId: 'alice', bodyText: '8시' });
    await dao.insertMessage(mine);
    await dao.insertMessage(
      message({
        messageId: 'gm-fix',
        senderId: 'alice',
        bodyText: encodeEditBodyText({ messageId: 'gm-mine', senderId: 'alice' }, '7시', '8시'),
        timestamp: Date.UTC(2026, 5, 24, 10, 31),
      }),
    );
    // 다른 멤버가 같은 메시지를 겨냥한 줄 — 내 삭제가 지우면 안 된다.
    await dao.insertMessage(
      message({
        messageId: 'gm-bob',
        senderId: 'bob',
        bodyText: encodeEditBodyText({ messageId: 'gm-mine', senderId: 'bob' }, '7시', '조작'),
        timestamp: Date.UTC(2026, 5, 24, 10, 32),
      }),
    );
    mockHookState.messages = [mine];
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    await act(async () => {
      fireEvent(view.getByText('8시'), 'longPress');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-group-msg-action-delete-all'));
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-group-msg-action-delete-all-confirm'));
    });
    expect(mockPostSignalMutate.mock.calls.map((c) => c[0])).toEqual([
      { type: 'delete', localMessageId: 'gm-mine', roomId: ROOM },
      { type: 'delete', localMessageId: 'gm-fix', roomId: ROOM },
    ]);
    expect((await dao.loadByGroup(ROOM)).map((m) => m.messageId)).toEqual(['gm-bob']);
  });
});

// 미디어·대용량 동영상·카드 말풍선은 자체 Pressable 이 터치 responder 를 가져가므로,
// 스레드가 `onLongPress` 를 자식까지 forward 하지 않으면 그 말풍선들에서는 공감/삭제
// 메뉴를 어떤 경로로도 열 수 없다(1:1 은 forward 하는데 그룹만 빠져 있었다).
// ⚠️ RNTL 의 fireEvent 는 조상으로 거슬러 올라가 핸들러를 찾기 때문에, 렌더 후
// fireEvent('longPress') 만으로는 이 회귀가 안 잡힌다 — **자식 컴포넌트가 실제로 받은
// prop** 을 본다.
describe('NormalGroupThreadE2ee · 작성 중 표시는 멤버만 (2026-10-31)', () => {
  afterEach(() => {
    useTypingStore.getState().reset();
    mockHookState.members = [];
  });

  it('멤버가 아닌 사람이 이 단톡 id 로 보낸 신호는 그리지 않고, 멤버의 신호만 그린다', async () => {
    mockHookState.members = ['alice', 'bob'];
    mockHookState.messages = [message({ messageId: 'gm-1', senderId: 'bob', bodyText: 'hi' })];
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    await act(async () => {
      applyTypingEvent({ sender: 'mallory', conversation_id: ROOM, state: 'start' }, Date.now());
    });
    expect(view.queryByTestId('typing-indicator')).toBeNull();
    await act(async () => {
      applyTypingEvent({ sender: 'bob', conversation_id: ROOM, state: 'start' }, Date.now());
    });
    expect(view.getByTestId('typing-indicator')).toBeTruthy();
  });
});

/**
 * 2026-10-31 — 비밀번호를 건 방(화면 잠금)은 앱을 벗어났다 돌아오면 방을 가린다. 댓글 화면은 스레드와
 * 다른 창(Modal)이라 스레드의 가림막이 닿지 않아, 앱 전환기에 원래 메시지 · 댓글이 그대로 보였다.
 * (단톡에는 입력창 잠금이 없어 댓글 화면 입력창은 그대로다.)
 */
describe('NormalGroupThreadE2ee · 화면 잠금은 댓글 화면도 가린다 (2026-10-31)', () => {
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
    mockPolicy.screenLockRequired = false;
  });

  const withComment = () => [
    message({ messageId: 'gm-q', senderId: 'bob', bodyText: '내일 7시?' }),
    message({
      messageId: 'gc-1',
      senderId: 'bob',
      bodyText: encodeCommentBodyText({ messageId: 'gm-q', senderId: 'bob' }, '내일 7시?', '좋아'),
      timestamp: Date.UTC(2026, 5, 24, 10, 31),
    }),
  ];

  async function openCommentsAndLeaveApp(view: RenderResult) {
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-group-comments-gm-q'));
    });
    await act(async () => {
      for (const handler of [...appStateHandlers]) handler('background');
    });
  }

  it('잠긴 방이면 앱이 뒤로 갈 때 열어 둔 댓글 화면 안에도 가림막이 선다', async () => {
    mockPolicy.screenLockRequired = true;
    mockHookState.messages = withComment();
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    await openCommentsAndLeaveApp(view);
    expect(within(view.getByTestId('comment-sheet')).getByTestId('screen-lock-cover')).toBeTruthy();
    // 단톡 댓글 화면의 입력창은 그대로다(입력창 잠금은 1:1 만).
    expect(view.getByTestId('comment-sheet-input')).toBeTruthy();
  });

  it('잠그지 않은 방이면 앱이 뒤로 가도 댓글 화면을 가리지 않는다', async () => {
    mockHookState.messages = withComment();
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    await openCommentsAndLeaveApp(view);
    expect(view.getByTestId('comment-sheet-parent')).toBeTruthy();
    expect(view.queryByTestId('screen-lock-cover')).toBeNull();
  });
});

describe('NormalGroupThreadE2ee · 헤더 인원수 (2026-10-20)', () => {
  afterEach(() => {
    delete mockSummary.member_count;
    mockHookState.members = [];
  });

  // 목록 "· N" 과 방 헤더 "N명" 이 서로 다른 출처를 봐서 숫자가 달랐다. 헤더도 목록과 같은
  // 서버 멤버 수를 쓴다 — 봉인 GroupState 는 방장 기기만 고칠 수 있어 뒤처질 수 있다.
  it('목록과 같은 서버 멤버 수를 그린다 (봉인 GroupState 가 뒤처져도)', async () => {
    mockSummary.member_count = 2;
    mockHookState.members = ['alice', 'bob', 'carol'];
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    expect(view.getByText('2 members')).toBeTruthy();
    expect(view.queryByText('3 members')).toBeNull();
  });

  it('서버 멤버 수가 없으면 참여자 목록 수로 센다', async () => {
    mockHookState.members = ['alice'];
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    // participant_user_ids 가 2명 — 목록 행과 같은 규칙(`toConversationRow`).
    expect(view.getByText('2 members')).toBeTruthy();
  });

  // 한국어 모드는 예전 문구 그대로다.
  it('한국어 모드에서는 "N명" 그대로 그린다', async () => {
    useLanguageStore.setState({ language: 'ko' });
    try {
      mockSummary.member_count = 2;
      const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
      expect(view.getByText('2명')).toBeTruthy();
      expect(view.getByLabelText('멤버 초대')).toBeTruthy();
    } finally {
      useLanguageStore.setState({ language: 'en' });
    }
  });
});

describe('NormalGroupThreadE2ee · 미디어/카드 말풍선 롱프레스', () => {
  const MEDIA_ID_HEX = 'aabbccddeeff00112233445566778899';
  const mediaBodyText = encodeMediaBodyText({
    contentType: 'image/jpeg',
    originalSize: 3,
    attachmentId: 'att-1',
    digest: new Uint8Array(32),
    mediaKey: new Uint8Array(32),
    mediaNonce: new Uint8Array(12),
  });
  const largeVideoBodyText = encodeMediaRefPayload({
    type: 'video',
    mime: 'video/mp4',
    name: 'clip_2026.mp4',
    size: 500 * 1024 * 1024,
    mediaId: 'media-1',
    fileKey: new Uint8Array(32),
    chunkSize: 1024 * 1024,
    chunkCount: 500,
  });

  it('미디어 말풍선에 onLongPress 를 forward 하고, 부르면 액션 메뉴가 열린다', async () => {
    mockHookState.messages = [
      message({ messageId: MEDIA_ID_HEX, senderId: 'alice', bodyText: mediaBodyText }),
    ];
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    expect(view.queryByTestId('normal-group-msg-action-backdrop')).toBeNull();

    const props = mockMediaBubbleProps[mockMediaBubbleProps.length - 1];
    expect(props).toBeDefined();
    expect(typeof props?.onLongPress).toBe('function');
    await act(async () => {
      props?.onLongPress?.();
    });
    // 내 메시지라 '나에게만/모두에게 삭제' 까지 그려진다.
    expect(view.queryByTestId('normal-group-msg-action-backdrop')).not.toBeNull();
    expect(view.queryByTestId('normal-group-msg-action-delete-all')).not.toBeNull();
  });

  it('대용량 동영상 카드에 onLongPress 를 forward 하고, 부르면 액션 메뉴가 열린다', async () => {
    mockHookState.messages = [
      message({ messageId: 'gm-lv', senderId: 'alice', bodyText: largeVideoBodyText }),
    ];
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    // 카드가 실제로 그려졌는지 먼저 못박는다 — 안 그려졌으면 아래 단언은 공허하다.
    expect(view.queryByTestId('large-video-bubble')).not.toBeNull();

    const card = mockLargeVideoBubbleProps[mockLargeVideoBubbleProps.length - 1];
    expect(typeof card?.onLongPress).toBe('function');
    await act(async () => {
      card?.onLongPress?.();
    });
    expect(view.queryByTestId('normal-group-msg-action-backdrop')).not.toBeNull();
  });

  it('카드 말풍선(BubbleBody)에 onLongPress 를 forward 하고, 부르면 액션 메뉴가 열린다', async () => {
    mockHookState.messages = [
      message({
        messageId: 'gm-card',
        senderId: 'alice',
        bodyText: buildFriendCardBody({ username: 'dave', nickname: '데이브', handle: 'dave' }),
      }),
    ];
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    expect(view.queryByTestId('friend-card')).not.toBeNull();

    const body = mockBubbleBodyProps[mockBubbleBodyProps.length - 1];
    expect(typeof body?.onLongPress).toBe('function');
    await act(async () => {
      body?.onLongPress?.();
    });
    expect(view.queryByTestId('normal-group-msg-action-backdrop')).not.toBeNull();
  });
});

/**
 * 스레드의 큰 동영상 뷰어 배선. 호스트나 messageId 가 빠져도 말풍선은 자기 모달로 조용히 열리므로,
 * "대표 행이 바뀌어도 남는다" 까지 봐야 배선이 빠진 것을 잡는다.
 */
describe('NormalGroupThreadE2ee · 큰 동영상 뷰어', () => {
  const videoId = (n: number) => n.toString(16).padStart(32, '0');
  const video = (n: number) =>
    message({
      messageId: videoId(n),
      senderId: 'bob',
      timestamp: Date.UTC(2026, 5, 24, 10, 30, n),
      bodyText: encodeMediaRefPayload({
        type: 'video',
        mime: 'video/mp4',
        name: `clip-${n}.mp4`,
        size: 500 * 1024 * 1024,
        mediaId: `media-${n}`,
        fileKey: new Uint8Array(32),
        chunkSize: 1024 * 1024,
        chunkCount: 500,
        album: { id: 'bundle-1', index: n - 1, count: 3, kind: 'video' },
      }),
    });
  // 매번 새 요소여야 한다 — 같은 요소를 다시 넘기면 React 가 렌더를 건너뛴다.
  const ui = () => <NormalGroupThreadE2ee conversationId={ROOM} />;

  it('묶음에 새 항목이 와 대표 행이 바뀌어도 뷰어가 남고, 그 메시지가 지워지면 닫힌다', async () => {
    // 첫 장만 도착한 동안은 묶음 없이 말풍선 하나로 그려진다.
    mockHookState.messages = [video(1)];
    const view = await render(ui());
    await fireEvent.press(await view.findByTestId('large-video-bubble'));
    await waitFor(() => expect(view.getAllByTestId('large-video-viewer')).toHaveLength(1));

    mockHookState.messages = [video(1), video(2), video(3)];
    await view.rerender(ui());
    await view.findByTestId(`media-album-large-video-${videoId(3)}`);
    expect(view.getAllByTestId('large-video-viewer')).toHaveLength(1);

    mockHookState.messages = [video(2), video(3)];
    await view.rerender(ui());
    await waitFor(() => expect(view.queryByTestId('large-video-viewer')).toBeNull());
  });
});

// 1:1 에서 온 바로가기 카드가 이 방으로 전달돼 올 수 있다. `onOpenSecretShortcut` 을
// 안 넘기면 `BubbleBody` 는 카드를 Pressable 없이 그리기만 해, 카드는 보이는데 눌러도
// 아무 일이 없다(다른 세 스레드는 이미 배선돼 있고 여기만 빠져 있었다).
describe('NormalGroupThreadE2ee · 받은 비밀채팅 바로가기 카드', () => {
  it('탭하면 봉투가 인증한 발신자를 그대로 넘긴다 (그 사람이 방장인 방으로)', async () => {
    mockHookState.messages = [
      message({ messageId: 'gm-sc', senderId: 'bob', bodyText: buildSecretShortcutCardBody() }),
    ];
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);

    const cardPressable = await view.findByTestId('secret-shortcut-card');
    await act(async () => {
      fireEvent.press(cardPressable);
    });

    expect(mockOpenSecretShortcut).toHaveBeenCalledTimes(1);
    const [payload, sender] = mockOpenSecretShortcut.mock.calls[0] as [
      { kind: string },
      string | null,
    ];
    expect(payload.kind).toBe('secret_shortcut');
    // 카드 본문이 아니라 메시지 봉투의 발신자여야 한다 — 본문은 보내는 쪽이 원하는
    // 대로 쓸 수 있어 방장을 위조할 수 있다.
    expect(sender).toBe('bob');
  });
});

/** `Invite Members` 화면에서 고른 사람이 돌아온다 — 방이 그 요청을 받아 초대한다. */
async function requestInvite(username: string) {
  await act(async () => {
    useInviteRequestStore.getState().request(ROOM, [{ username, nickname: username }]);
  });
}

describe('NormalGroupThreadE2ee · 멤버 초대', () => {
  // 훅은 예전부터 `inviteMember` 를 돌려주고 있었는데 스레드가 구조분해조차 하지 않아
  // 방을 만든 뒤에는 앱 어디에도 사람을 더 부를 수단이 없었다(비밀 그룹이 먼저 데인
  // 자리). 진입점 → 친구 선택 → 훅 호출까지가 한 줄이라도 끊기면 다시 그 상태다.
  it('고른 사람을 inviteMember 에 username 으로 넘긴다', async () => {
    mockHookState.inviteMember.mockResolvedValueOnce({ delivered: ['carol'] });
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);

    await requestInvite('carol');

    // ⚠️ user_id 가 아니라 username 이다 — 서버 멤버 목록(participant_user_ids)과
    // sender key 봉인 상대가 모두 username 을 키로 쓴다.
    await waitFor(() => expect(mockHookState.inviteMember).toHaveBeenCalledWith('carol'));
    expect(mockHookState.inviteMember).not.toHaveBeenCalledWith('uid-carol');
  });

  // 2026-11-03: Invite Members 화면(Figma 3593:40379)은 고른 사람만 남기고 방으로 돌아온다 — 방이
  // 한 명씩 초대하고 결과를 한 번에 알린다. 다른 방의 요청에는 반응하지 않고, 쓰고 나면 지운다.
  it('Invite Members 화면에서 고른 사람들을 방이 차례로 초대하고, 한 번에 알린다', async () => {
    mockHookState.inviteMember
      .mockResolvedValueOnce({ delivered: ['carol'] })
      .mockResolvedValueOnce({ delivered: ['dave'] });
    useInviteRequestStore.getState().request('g_other', [{ username: 'zed', nickname: 'Zed' }]);
    await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    await act(async () => {});
    expect(mockHookState.inviteMember).not.toHaveBeenCalled();

    await act(async () => {
      useInviteRequestStore.getState().request(ROOM, [
        { username: 'carol', nickname: 'Carol' },
        { username: 'dave', nickname: 'Dave' },
      ]);
    });

    await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(1));
    expect(mockHookState.inviteMember.mock.calls).toEqual([['carol'], ['dave']]);
    expect(alertSpy.mock.calls[0]?.[0]).toBe('Invited');
    expect(String(alertSpy.mock.calls[0]?.[1])).toContain('Carol, Dave');
    expect(useInviteRequestStore.getState().roomId).toBeNull();
  });

  it('키 배포까지 성공하면 초대 완료를 알린다', async () => {
    mockHookState.inviteMember.mockResolvedValueOnce({ delivered: ['carol'] });
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);

    await requestInvite('carol');

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0]?.[0]).toBe('Invited');
  });

  it('여러 명이 실패하면 사람마다 이유를 모두 알린다', async () => {
    mockHookState.inviteMember
      .mockResolvedValueOnce({ delivered: [] })
      .mockResolvedValueOnce({ delivered: [] });
    await render(<NormalGroupThreadE2ee conversationId={ROOM} />);

    await act(async () => {
      useInviteRequestStore.getState().request(ROOM, [
        { username: 'carol', nickname: 'carol' },
        { username: 'dave', nickname: 'dave' },
      ]);
    });

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    const body = String(alertSpy.mock.calls[0]?.[1]);
    expect(body).toContain('carol');
    expect(body).toContain('dave');
  });

  // `delivered` 는 sender key 배포 봉투가 실제로 큐에 들어간 사람 목록이다. 여기
  // 이름이 없으면 그 사람은 방에는 있지만 내 메시지를 하나도 못 푼다 — 이걸 '초대
  // 완료' 로 뭉개면 사용자는 상대가 침묵하는 이유를 영영 알 수 없다.
  it('delivered 가 빈 성공 응답은 키 전달 실패로 알린다', async () => {
    mockHookState.inviteMember.mockResolvedValueOnce({ delivered: [] });
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);

    await requestInvite('carol');

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0]?.[0]).toBe('Invited, but key delivery failed');
    expect(String(alertSpy.mock.calls[0]?.[1])).toContain('once more');
  });

  // ②③ 에서 던졌으면 그 사람은 이미 서버 방 멤버인데 키만 없다 — "초대 실패" 로
  // 알리면 사용자는 안 들어갔다고 믿고 유령 멤버가 남는다.
  it('②③ 키 배포 실패는 부분 성공으로 알린다', async () => {
    mockHookState.inviteMember.mockRejectedValueOnce(
      new NormalGroupInviteError(
        'key-distribution',
        ROOM,
        'carol',
        new Error('HTTP 500 sender_key_dist'),
      ),
    );
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);

    await requestInvite('carol');

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0]?.[0]).toBe('Invited, but key delivery failed');
  });

  it('① 이전 단계(내 키 미준비) 실패는 따로 알리고 원문 에러를 노출하지 않는다', async () => {
    mockHookState.inviteMember.mockRejectedValueOnce(
      new NormalGroupInviteError('not-ready', ROOM, 'carol', new Error('no sender chain')),
    );
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);

    await requestInvite('carol');

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0]?.[0]).toBe("Can't invite yet");
    expect(String(alertSpy.mock.calls[0]?.[1])).not.toContain('sender chain');
  });

  it('서버 초대 자체가 실패하면 "초대 실패" 로 알린다 (개발자용 원문 미노출)', async () => {
    mockHookState.inviteMember.mockRejectedValueOnce(
      new NormalGroupInviteError('server-invite', ROOM, 'carol', new Error('HTTP 503 upstream')),
    );
    const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);

    await requestInvite('carol');

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0]?.[0]).toBe('Invite failed');
    expect(String(alertSpy.mock.calls[0]?.[1])).not.toContain('503');
  });
});

describe('NormalGroupThreadE2ee · 시스템 알림 자리', () => {
  /**
   * 방을 나갔다 다시 들어오는 것만으로 줄이 맨 아래로 내려가면 안 된다.
   *
   * `positionedNoticeKeys` 는 `useRef` 라 언마운트에 비워지는데 알림은 전역 store 에
   * 살아남는다. 그래서 재진입 시 이미 자리를 잡은 줄까지 '처음 보는 줄' 로 판정돼
   * `rebindAnchors` 가 전부 최신 말풍선으로 몰아 버렸다 (2026-09-27 제보).
   */
  it('방을 다시 열어도 이미 잡힌 자리를 옮기지 않는다', async () => {
    mockHookState.messages = [
      message({ messageId: 'gm-1', senderId: 'alice', bodyText: 'older', timestamp: 1_000 }),
      message({ messageId: 'gm-2', senderId: 'bob', bodyText: 'newer', timestamp: 2_000 }),
    ];
    // 옛 말풍선(gm-1)에 이미 묶인 줄. 화면이 열리기 **전**에 들어온 것으로 둔다.
    useSystemNoticeStore.setState({
      byRoom: {
        [ROOM]: [
          {
            text: '밥형님이 초대되었습니다.',
            ts: Date.now() - 60_000,
            sortTs: 1_000,
            byUserId: null,
          },
        ],
      },
    });

    const first = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    first.unmount();
    const second = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    expect(second.queryByTestId('system-notice-strip')).not.toBeNull();

    const anchors = (useSystemNoticeStore.getState().byRoom[ROOM] ?? []).map((n) => n.sortTs);
    expect(anchors).toEqual([1_000]);

    useSystemNoticeStore.setState({ byRoom: {} });
  });
});

describe('NormalGroupThreadE2ee · 라임이는 일반 보호로 가린 글을 읽지 않는다', () => {
  it('잠김 · 깨짐 · 잠긴 수정본이 가린 평문 원본은 본문 없이 — 보이는 글은 그대로', async () => {
    mockLimeMessages.length = 0;
    mockHookState.messages = [
      message({ messageId: 'gm-o', senderId: 'bob', bodyText: '평문 원본', timestamp: 100 }),
      message({
        messageId: 'gm-e',
        senderId: 'bob',
        bodyText: null,
        lockedByAuthorId: 'bob',
        protectedAuthor: true,
        sealedKind: 'edit',
        sealedTargetId: 'gm-o',
        timestamp: 200,
      }),
      // 본문이 남아 있어도 가린 글이면 라임이에게는 없는 글이다.
      message({
        messageId: 'gm-locked',
        senderId: 'carol',
        bodyText: '모듈 없을 때 온 글',
        lockedByAuthorId: 'carol',
        protectedAuthor: true,
        sealedKind: 'msg',
        timestamp: 300,
      }),
      message({
        messageId: 'gm-broken',
        senderId: 'bob',
        bodyText: null,
        sealedBroken: true,
        timestamp: 400,
      }),
      message({ messageId: 'gm-open', senderId: 'bob', bodyText: '보이는 글', timestamp: 500 }),
    ];
    await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
    // 앞 테스트에 이어 돌면 첫 렌더가 한 박자 늦게 붙는다 — 스레드가 라임이를 부를 때까지 기다린다.
    await waitFor(() => expect(mockLimeMessages.length).toBeGreaterThan(0));
    const seen = new Map((mockLimeMessages.at(-1) ?? []).map((m) => [m.messageId, m.bodyText]));
    expect(seen.get('gm-o')).toBeNull();
    expect(seen.get('gm-locked')).toBeNull();
    expect(seen.get('gm-broken')).toBeNull();
    expect(seen.get('gm-open')).toBe('보이는 글');
    // 수정본 줄은 원본에 접혀 목록에 없다.
    expect(seen.has('gm-e')).toBe(false);
  });
});

it('일반 그룹은 키워드가 새로 와도 캐릭터 무대와 밑줄을 마운트하지 않는다', async () => {
  const view = await render(<NormalGroupThreadE2ee conversationId={ROOM} />);
  mockHookState.messages = [
    message({
      messageId: 'no-motion-group',
      senderId: 'bob',
      bodyText: '안녕 축하!',
      timestamp: Date.now(),
    }),
  ];
  await view.rerender(<NormalGroupThreadE2ee conversationId={ROOM} />);
  expect(view.queryByTestId('pixel-motion-spacer')).toBeNull();
  expect(view.queryByTestId('pixel-motion-stage', { includeHiddenElements: true })).toBeNull();
  expect(view.queryByTestId('bubble-motion-word')).toBeNull();
});
