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
import { Alert } from 'react-native';

import { useAuthStore } from '@/store/auth-store';

import type { MediaBody } from '@/crypto/normal/media';
import { encodeMediaRefPayload } from '@/features/media/media-envelope';
import type { NormalMediaMessageBubbleProps } from '@/features/chats/components/normal-media-message-bubble';
import { formatNormalMessageTime } from '@/features/chats/normal-chat-model';
import type { NormalGroupMessage } from '@/features/chats/normal-group-message-db';
import { useInviteRequestStore } from '@/features/chats/invite-request-store';
import { useSystemNoticeStore } from '@/features/chats/system-notice-store';
import type { UseNormalGroupResult } from '@/features/chats/use-normal-group';

/**
 * 비밀 그룹 스레드 · 미디어 말풍선 계약 고정 (2026-08-05 회귀 방어).
 *
 * 이 스위트가 지키는 두 구멍은 둘 다 `SecretGroupBubble` 이 `NormalMediaMessageBubble`
 * 에 **무엇을 넘기는가** 하나로 갈린다. 그래서 렌더 결과가 아니라 넘어간 props 를
 * 직접 본다 — 말풍선 안쪽이 어떻게 그려지는지는 이 방의 안전과 무관하고, 실제로
 * 위험한 것은 전달된 계약 그 자체다.
 *
 *   1. `previewOnly` 가 빠지면 말풍선이 마운트되자마자 원본을 받아 **복호된 평문
 *      사진을 대화 목록에 그대로 깔아 둔다**. 스크롤만 내려도 방 전체 사진이 평문으로
 *      노출되니 비밀방의 전제가 무너진다.
 *   2. `save` 를 조건 없이 넘기면 뷰어에 승인 없이 바로 갤러리에 저장되는 [저장]
 *      버튼이 붙는다. 비밀 1:1 은 남의 미디어를 저장하려면 상대 승인을 거치는데,
 *      같은 비밀방인데 그룹에서만 남의 사진이 무단으로 갤러리로 나가는 구멍이 된다.
 *
 * ⚠️ 이 스위트도 레포 규율대로 `QueryClientProvider` 를 씌우지 않는다. React Query 를
 * 타는 훅(`useConversationList` · `useRoomPolicy` · `use-read-receipts` ·
 * `use-avatar-resolver` · `disappearing-messages`)은 전부 mock 으로 갈아끼운다 —
 * `__tests__/features/chats/normal-group-thread-e2ee.test.tsx` 와 같은 조립이다.
 */

/** 말풍선이 실제로 받은 props. 각 테스트에서 인자까지 단언한다. */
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

// 방 정책 — '다운 금지' 값이 말풍선까지 그대로 흘러가는지 보려면 테스트마다 바꿔야
// 하므로 가변 객체로 둔다. 실제 훅은 useQuery 라 provider 를 요구한다.
const mockPolicy = {
  disappearAfterSec: 0,
  readReceiptEnabled: true,
  tapToRevealEnabled: false,
  blockDownload: false,
  screenLockRequired: false,
};
jest.mock('@/features/chats/use-room-policy', () => ({
  useRoomPolicy: () => mockPolicy,
}));

jest.mock('@/features/friends/use-avatar-resolver', () => ({
  useAvatarResolver: () => () => null,
}));

// 발신자 닉네임 리졸버. 실제 훅은 `useFriends()`(useQuery) 를 타므로 provider 없는
// 이 스위트에서는 렌더 단계에서 통째로 죽는다 — `useAvatarResolver` 와 같은 방식으로
// 표면만 갈아끼운다. 아이디→닉네임이 실제로 적용되는지 봐야 하므로 항등이 아니라
// 진짜 맵을 준다(항등을 돌려주면 아이디가 그대로 찍혀도 테스트가 통과해 버린다).
const mockNicknames: Record<string, string> = { alice: '앨리스', bob: '보비' };
// ⚠️ 두 export 를 **모두** — 스레드는 `useRoomDisplayName` 을 쓴다.
jest.mock('@/features/friends/use-display-name', () => ({
  useDisplayName: () => (username: string) => mockNicknames[username] ?? username,
  useRoomDisplayName: () => (username: string) => mockNicknames[username] ?? username,
}));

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
}));

jest.mock('@/features/chats/use-read-receipts', () => ({
  useReadReceipts: () => () => 0,
  latestTimestamp: () => 0,
  peerMessagesOf: () => [],
}));

// 공지 바도 같은 요약에서 나온다 — 테스트가 `notice` 를 바꿔 끼울 수 있게 열어 둔다.
// 초대 버튼은 방장 · 부방장에게만 보인다(2026-10-21) — 기본은 방장으로 두고 초대 권한
// 테스트만 바꿔 끼운다.
const mockSummary: {
  notice?: string | null;
  my_role?: string | null;
  owner_username?: string | null;
} = {};
jest.mock('@/api/hooks/useConversations', () => ({
  useConversationList: () => ({
    list: [
      {
        conversation_id: 'sg-a',
        type: 'group',
        title: '비밀팟',
        participant_user_ids: ['alice', 'bob'],
        unread_count: 0,
        notice: mockSummary.notice ?? null,
        my_role: mockSummary.my_role,
        owner_username: mockSummary.owner_username,
      },
    ],
  }),
}));

jest.mock('@/features/chats/disappearing-messages', () => ({
  useDisappearOnSend: () => () => undefined,
  deleteDisappearedMessage: jest.fn(),
  parseDisappearSeconds: () => 0,
  parseDisappearIsSecret: () => true,
  DISAPPEAR_SIGNAL: 'disappear',
}));

// 화면 캡처 가드는 expo-screen-capture 네이티브 + 네비게이션 포커스를 탄다.
// 이 스위트가 보는 것과 무관하므로 표면만 비운다.
jest.mock('@/features/media/use-screen-capture-guard', () => ({
  useScreenCaptureGuard: () => undefined,
}));

// 롱프레스 액션 메뉴('모두에게 삭제'·수정 신호)와 저장 승인 응답이 react-query
// mutation 을 쓴다. 이 스위트의 관심사가 아니고, 그대로 두면 QueryClientProvider 를
// 끌고 와야 한다 — 위 데이터 훅들과 같은 규율로 mock 한다.
jest.mock('@/api/hooks/useMessages', () => ({
  usePostSignal: () => ({ mutate: jest.fn() }),
}));

// 리액션(공감)도 내부에서 usePostSignal 을 탄다 — 같은 규율.
jest.mock('@/features/chats/use-message-reactions', () => ({
  useReactionsFor: () => ({}),
  useToggleReaction: () => jest.fn(),
  useReactionToggler: () => jest.fn(),
}));

// 저장 승인 코디네이터가 방 소켓을 직접 구독한다(`chatSocket.connect` + onType).
// 실소켓을 열 이유가 없으니 표면만 비운다 — 구독 해제 함수까지 돌려줘야 unmount
// 정리에서 안 죽는다.
jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: {
    connect: jest.fn(),
    onType: jest.fn(() => () => {}),
    onEvent: jest.fn(() => () => {}),
    send: jest.fn(),
  },
}));

// K_author 재실 게이트 — 입장/퇴장이 relay 신호(네트워크)를 쏜다. 이 스위트가 보는
// 미디어 계약과 무관하므로 배선만 끊는다.
jest.mock('@/features/module/option-b/use-room-presence', () => ({
  useRoomKAuthorPresence: () => undefined,
}));

const mockHookState: {
  messages: NormalGroupMessage[];
  members: string[];
} = { messages: [], members: ['alice', 'bob'] };

// 초대는 "훅이 돌려준 함수를 스레드가 실제로 부르는가" 가 전부이므로, 렌더마다 새로
// 만들어지지 않는 **고정 mock** 이어야 호출 인자를 단언할 수 있다.
const mockInviteMember = jest.fn(async (_inviteeId: string) => ({ delivered: [] as string[] }));

// 전송도 고정 mock — 파이프라인 미준비 fallback(`noopSendMessage`)은 throw 가 아니라
// **빈 messageId('')를 정상 반환**하므로, 반환값을 테스트마다 바꿔 그 경로를 재현한다.
const mockSendMessage = jest.fn(async (_text: string) => 'sent-id');

jest.mock('@/features/module/option-b/use-secret-group', () => ({
  useSecretGroup: (_id: string): UseNormalGroupResult => ({
    messages: mockHookState.messages,
    members: mockHookState.members,
    sendMessage: mockSendMessage,
    sendMediaMessage: jest.fn(async () => undefined),
    retryMessage: jest.fn(async () => undefined),
    markRead: jest.fn(() => undefined),
    inviteMember: mockInviteMember,
    leaveGroup: jest.fn(async () => undefined),
  }),
}));

// 대용량 동영상 경로 — 진행률만 바꿔 끼우면 "업로드 중 첨부 잠금" 을 그대로 볼 수 있다.
// 실제 훅은 파일시스템·청크 업로더를 탄다.
const mockLargeVideo: {
  progress: { phase: 'encrypting' | 'uploading'; fraction: number } | null;
} = { progress: null };
jest.mock('@/features/chats/use-normal-large-video-send', () => ({
  useNormalLargeVideoSend: () => ({
    progress: mockLargeVideo.progress,
    error: null,
    failureReason: null,
    readFailureReason: () => null,
    prepareLargeVideo: jest.fn(async () => null),
  }),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { encodeMediaBodyText } = require('@/features/chats/normal-media-body-codec') as {
  encodeMediaBodyText: (body: MediaBody, options?: { filename?: string }) => string;
};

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

const { SecretE2eeGroupThread } =
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@/features/module/option-b/components/secret-group-thread-e2ee') as {
    SecretE2eeGroupThread: (props: { conversationId: string }) => ReactElement;
  };

const ROOM = 'sg-a';

/**
 * messageId 는 **32자 hex** 여야 한다 — 말풍선이 `messageIdHexToBytes` 로 16B 를
 * 복원해 미디어 AD 를 재조립하기 때문이다. 아니면 미디어 분기 자체가 통째로
 * 빠져(`media === null`) 이 스위트가 아무것도 검증하지 못한 채 통과한다.
 */
const MINE_ID = '00112233445566778899aabbccddeeff';
const MINE_ID_BYTES = [
  0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff,
];
const THEIRS_ID = 'ffeeddccbbaa99887766554433221100';

function mediaBody(over: Partial<MediaBody> = {}): MediaBody {
  return {
    contentType: 'image/jpeg',
    originalSize: 4096,
    attachmentId: 'srv-att-secret',
    digest: new Uint8Array(32).fill(1),
    mediaKey: new Uint8Array(32).fill(2),
    mediaNonce: new Uint8Array(12).fill(3),
    ...over,
  };
}

/** 진짜 sentinel 본문을 만든다 — 말풍선의 미디어 분기를 실제로 타게 하려면 필요하다. */
function mediaMessage(over: {
  messageId: string;
  senderId: string;
  body?: MediaBody;
  filename?: string;
}): NormalGroupMessage {
  const body = over.body ?? mediaBody();
  return {
    messageId: over.messageId,
    groupId: ROOM,
    senderId: over.senderId,
    bodyText: encodeMediaBodyText(body, {
      ...(over.filename !== undefined && { filename: over.filename }),
    }),
    timestamp: Date.UTC(2026, 7, 5, 9, 0),
    status: 'sent',
  };
}

/** 미디어가 아닌 평범한 텍스트 메시지 — 발신자 라벨만 볼 때 쓴다. */
function textMessage(messageId: string, senderId: string): NormalGroupMessage {
  return {
    messageId,
    groupId: ROOM,
    senderId,
    bodyText: '안녕',
    timestamp: Date.UTC(2026, 7, 5, 9, 0),
    status: 'sent',
  };
}

/**
 * 잠긴 메시지 — K_author 회수(자석 뗌 · 방 나감 · 생존증명 만료) 후 DAO
 * (`secret-group-message-db` rowToMessage)가 돌려주는 모양 그대로: bodyText=null +
 * `lockedByAuthorId` 세팅. UI 는 이 필드로만 잠금을 알 수 있다.
 */
function lockedMessage(messageId: string, senderId: string): NormalGroupMessage {
  return {
    messageId,
    groupId: ROOM,
    senderId,
    bodyText: null,
    timestamp: Date.UTC(2026, 7, 5, 9, 0),
    status: 'sent',
    lockedByAuthorId: senderId,
  };
}

function propsFor(messageId: string): NormalMediaMessageBubbleProps {
  const found = mockMediaBubbleProps.find((p) => p.body.attachmentId === attachmentIdOf(messageId));
  if (found === undefined) {
    throw new Error(`media bubble for ${messageId} was never rendered`);
  }
  return found;
}

/** 두 말풍선을 구분하려고 attachmentId 를 messageId 와 1:1 로 묶어 둔다. */
function attachmentIdOf(messageId: string): string {
  return `att-${messageId.slice(0, 4)}`;
}

// Alert 는 이 화면이 결과를 사용자에게 알리는 **유일한** 통로다(초대 성공·부분 실패·
// 첨부 중). 눌러도 아무 일이 없는 것과 구분하려면 호출 인자를 직접 봐야 한다.
const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);

beforeEach(() => {
  mockMediaBubbleProps.length = 0;
  mockPolicy.blockDownload = false;
  mockSummary.notice = null;
  mockSummary.my_role = 'owner';
  mockSummary.owner_username = 'alice';
  mockLargeVideo.progress = null;
  mockInviteMember.mockClear();
  mockInviteMember.mockResolvedValue({ delivered: ['carol'] });
  mockSendMessage.mockClear();
  mockSendMessage.mockImplementation(async (_text: string) => 'sent-id');
  alertSpy.mockClear();
  mockHookState.members = ['alice', 'bob'];
  mockHookState.messages = [
    mediaMessage({
      messageId: MINE_ID,
      senderId: 'alice',
      body: mediaBody({ attachmentId: attachmentIdOf(MINE_ID) }),
      filename: 'secret.jpg',
    }),
    mediaMessage({
      messageId: THEIRS_ID,
      senderId: 'bob',
      body: mediaBody({ attachmentId: attachmentIdOf(THEIRS_ID) }),
    }),
  ];
  useAuthStore.setState({ username: 'alice', nickname: 'Alice' });
});

afterEach(() => {
  cleanup();
});

describe('비밀 그룹 미디어 말풍선 · previewOnly', () => {
  // `previewOnly` 가 빠지면 말풍선이 mount 즉시 원본을 받아 복호된 평문 사진을
  // 대화 목록에 깔아 둔다. 내 것이든 남의 것이든 예외가 없어야 한다 — 한쪽만
  // 열어 줘도 스크롤 한 번에 그 방의 사진이 평문으로 드러난다.
  it('내 미디어 · 남의 미디어 모두 previewOnly=true 로 넘어간다', async () => {
    await render(<SecretE2eeGroupThread conversationId={ROOM} />);

    // 두 말풍선이 실제로 미디어 분기를 탔는지 먼저 못 박는다 — sentinel 해석이
    // 깨지면 아래 단언이 하나도 실행되지 않은 채 통과할 수 있다.
    expect(mockMediaBubbleProps).toHaveLength(2);
    expect(propsFor(MINE_ID).previewOnly).toBe(true);
    expect(propsFor(THEIRS_ID).previewOnly).toBe(true);
  });

  it('미디어 봉투와 messageId 바이트를 그대로 넘긴다 (AD 재조립의 근거)', async () => {
    await render(<SecretE2eeGroupThread conversationId={ROOM} />);

    const mine = propsFor(MINE_ID);
    expect(mine.body.contentType).toBe('image/jpeg');
    expect(mine.body.originalSize).toBe(4096);
    expect(Array.from(mine.messageId)).toEqual(MINE_ID_BYTES);
    expect(mine.filename).toBe('secret.jpg');
  });
});

describe('비밀 그룹 미디어 말풍선 · 저장 UI 없음', () => {
  it('보낸 사람과 받은 사람 모두 저장 기능을 받지 않는다', async () => {
    await render(<SecretE2eeGroupThread conversationId={ROOM} />);

    expect(mockMediaBubbleProps).toHaveLength(2);
    expect('save' in propsFor(THEIRS_ID)).toBe(false);
    expect('save' in propsFor(MINE_ID)).toBe(false);
  });
});

describe('비밀 그룹 · 발신자 이름', () => {
  // 말풍선이 `message.senderId` 를 그대로 찍고 있었다 — 화면에도 화면 캡처에도 멤버의
  // 실제 계정 아이디가 노출된다. 비밀방에서 특히 나쁘다.
  it('상대 말풍선에 아이디가 아니라 닉네임을 찍는다', async () => {
    mockHookState.messages = [textMessage(THEIRS_ID, 'bob')];
    const view = await render(<SecretE2eeGroupThread conversationId={ROOM} />);

    // 아바타 이니셜도 같은 이름에서 나오므로 두 곳에 뜬다 — 하나만 있다고 단언하지 않는다.
    expect(view.getAllByText('보비').length).toBeGreaterThan(0);
    // 아이디가 어디에도 남아 있으면 안 된다 — 라벨만 바꾸고 아바타 자리에 아이디를
    // 그대로 두는 식의 절반짜리 수정을 막는다.
    expect(view.queryByText('bob')).toBeNull();
  });

  // 아바타는 **username 으로** 찾는다(`useAvatarResolver`). 표시 이름으로 바꿔 넘기면
  // 조회가 통째로 빗나가 모두가 이니셜 폴백이 된다 — 화면상 "닉네임은 나오는데 사진이
  // 사라졌다" 로 보이고 원인을 짚기 어렵다.
  it('아바타 조회 키는 여전히 senderId(username) 다', async () => {
    mockHookState.messages = [textMessage(THEIRS_ID, 'bob')];
    const view = await render(<SecretE2eeGroupThread conversationId={ROOM} />);

    expect(view.queryByTestId('chat-avatar-bob')).not.toBeNull();
  });
});

/**
 * 말풍선 묶음 (2026-10-23 · 카톡처럼) — 이 방은 알림 줄("OOO님이 나갔습니다")이 메시지와 **같은
 * 목록의 행**이다. 목록이 넘겨 주는 번호는 알림이 낀 행 번호라, 그대로 메시지 배열에 대면
 * 알림보다 위의 말풍선이 엉뚱한 이웃(자기 자신 포함)을 봤다 — 맨 아래에 알림이 하나만 있어도
 * 가장 최근 말풍선이 자기 자신을 "더 최근 이웃" 으로 보고 시각을 잃었다.
 */
describe('비밀 그룹 · 말풍선 묶음 (알림 줄이 낀 목록)', () => {
  const T = (second: number, minute = 0) => new Date(2026, 7, 5, 9, minute, second).getTime();
  const LABEL = formatNormalMessageTime(T(0));
  const rowOf = (view: RenderResult, id: string) =>
    within(view.getByTestId(`secret-group-e2ee-bubble-${id}`));
  const say = (messageId: string, senderId: string, at: number): NormalGroupMessage => ({
    ...textMessage(messageId, senderId),
    timestamp: at,
  });

  afterEach(() => useSystemNoticeStore.setState({ byRoom: {} }));

  it('맨 아래 알림 줄이 있어도 시각은 묶음의 마지막 말풍선, 이름은 첫 말풍선에 붙는다', async () => {
    mockHookState.messages = [say('b-1', 'bob', T(1)), say('b-2', 'bob', T(30))];
    // 마지막 메시지 뒤에 생긴 알림 — 화면 맨 아래(행 0)에 선다.
    useSystemNoticeStore.setState({
      byRoom: {
        [ROOM]: [{ text: '캐롤님이 나갔습니다.', ts: T(40), sortTs: T(30), byUserId: 'carol' }],
      },
    });
    const view = await render(<SecretE2eeGroupThread conversationId={ROOM} />);

    // 저장된 문장은 한국어 그대로 — 영어 화면은 그릴 때만 옮긴다.
    expect(view.getByText('캐롤 left.')).toBeTruthy();
    expect(view.getAllByText(LABEL)).toHaveLength(1);
    expect(rowOf(view, 'b-2').getByText(LABEL)).toBeTruthy();
    expect(rowOf(view, 'b-1').queryByText(LABEL)).toBeNull();
    expect(rowOf(view, 'b-1').queryAllByText('보비').length).toBeGreaterThan(0);
    expect(rowOf(view, 'b-2').queryAllByText('보비')).toHaveLength(0);
  });

  it('내 말풍선도 시각은 묶음 끝에만 — 다른 분이면 따로 붙는다', async () => {
    mockHookState.messages = [
      say('a-1', 'alice', T(1)),
      say('a-2', 'alice', T(20)),
      say('a-3', 'alice', T(5, 1)),
    ];
    const view = await render(<SecretE2eeGroupThread conversationId={ROOM} />);

    expect(rowOf(view, 'a-1').queryByText(LABEL)).toBeNull();
    expect(rowOf(view, 'a-2').getByText(LABEL)).toBeTruthy();
    expect(rowOf(view, 'a-3').getByText(formatNormalMessageTime(T(5, 1)))).toBeTruthy();
  });
});

describe('비밀 그룹 · 대용량 업로드 중 첨부 잠금', () => {
  // `disabled={uploading}` 의 `uploading` 은 인라인 경로 state 뿐이라, 2GB 대용량
  // 업로드가 도는 동안에는 계속 false 였다 — `+` 가 눌리고 `sendVideo` 재진입이 가능해
  // 진행 중인 전송 위에 또 하나가 얹혔다.
  it('대용량 진행률이 살아 있으면 첨부 버튼이 잠긴다', async () => {
    mockLargeVideo.progress = { phase: 'uploading', fraction: 0.4 };
    const view = await render(<SecretE2eeGroupThread conversationId={ROOM} />);

    expect(view.getByTestId('secret-group-e2ee-attach').props.accessibilityState?.disabled).toBe(
      true,
    );
  });

  it('진행 중이 아니면 첨부 버튼은 열려 있다', async () => {
    mockLargeVideo.progress = null;
    const view = await render(<SecretE2eeGroupThread conversationId={ROOM} />);

    expect(view.getByTestId('secret-group-e2ee-attach').props.accessibilityState?.disabled).toBe(
      false,
    );
  });
});

describe('비밀 그룹 · 초대 권한 (방장 · 부방장만)', () => {
  // 서버(`POST /members`)가 sg_ 방은 owner · admin 만 받는다. 일반 멤버에게 버튼을 보이면
  // 눌러 봐야 403 이다.
  it('일반 멤버에게는 초대 버튼이 없다', async () => {
    mockSummary.my_role = 'member';
    mockSummary.owner_username = 'bob';
    const view = await render(<SecretE2eeGroupThread conversationId={ROOM} />);
    expect(view.queryByTestId('secret-group-e2ee-invite')).toBeNull();
  });

  it('부방장에게는 초대 버튼이 있다', async () => {
    mockSummary.my_role = 'admin';
    mockSummary.owner_username = 'bob';
    const view = await render(<SecretE2eeGroupThread conversationId={ROOM} />);
    expect(view.getByTestId('secret-group-e2ee-invite')).toBeTruthy();
  });

  it('역할을 모르면 방장 이름으로 판단한다 — 내가 방장이면 보인다', async () => {
    mockSummary.my_role = null;
    mockSummary.owner_username = 'alice';
    const view = await render(<SecretE2eeGroupThread conversationId={ROOM} />);
    expect(view.getByTestId('secret-group-e2ee-invite')).toBeTruthy();
  });

  it('역할을 모르고 방장도 아니면 안 보인다', async () => {
    mockSummary.my_role = null;
    mockSummary.owner_username = 'bob';
    const view = await render(<SecretE2eeGroupThread conversationId={ROOM} />);
    expect(view.queryByTestId('secret-group-e2ee-invite')).toBeNull();
  });
});

/** `Invite Members` 화면에서 고른 사람이 돌아온다 — 방이 그 요청을 받아 초대한다. */
async function requestInvite(username: string) {
  await act(async () => {
    useInviteRequestStore.getState().request(ROOM, [{ username, nickname: '캐롤' }]);
  });
}

describe('비밀 그룹 · 멤버 초대', () => {
  // 훅은 예전부터 `inviteMember` 를 돌려주고 있었는데 스레드가 구조분해조차 하지 않아
  // 앱 어디에도 사람을 더 부를 수단이 없었다. 진입점 → 친구 선택 → 훅 호출까지가
  // 한 줄이라도 끊기면 다시 그 상태로 돌아간다.
  it('고른 사람을 inviteMember 에 username 으로 넘긴다', async () => {
    const view = await render(<SecretE2eeGroupThread conversationId={ROOM} />);
    await requestInvite('carol');

    // ⚠️ user_id 가 아니라 username 이다 — 서버 멤버 목록(participant_user_ids) 과
    // sender key 봉인 상대가 모두 username 을 키로 쓴다.
    await waitFor(() => expect(mockInviteMember).toHaveBeenCalledWith('carol'));
    expect(mockInviteMember).not.toHaveBeenCalledWith('uid-carol');
  });

  it('키 배포까지 성공하면 초대 완료를 알린다', async () => {
    mockInviteMember.mockResolvedValue({ delivered: ['carol'] });
    const view = await render(<SecretE2eeGroupThread conversationId={ROOM} />);
    await requestInvite('carol');

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0][0]).toBe('Invited');
  });

  // `delivered` 는 sender key 배포 봉투가 실제로 큐에 들어간 사람 목록이다. 여기에
  // 이름이 없으면 그 사람은 방에는 있지만 내 메시지를 하나도 못 푼다 — 이걸 '초대 완료'
  // 로 뭉개면 사용자는 상대가 침묵하는 이유를 영영 알 수 없다.
  it('멤버 목록엔 들어갔지만 키가 안 갔으면 그 사실을 알린다', async () => {
    mockInviteMember.mockResolvedValue({ delivered: [] });
    const view = await render(<SecretE2eeGroupThread conversationId={ROOM} />);
    await requestInvite('carol');

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0][0]).not.toBe('Invited');
    expect(String(alertSpy.mock.calls[0][1])).toContain('캐롤');
  });

  it('초대가 던지면 조용히 삼키지 않고 실패를 알린다', async () => {
    mockInviteMember.mockRejectedValue(new Error('no sender chain for group sg-a'));
    const view = await render(<SecretE2eeGroupThread conversationId={ROOM} />);
    await requestInvite('carol');

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0][0]).toBe('Invite Failed');
  });

  // 개발자용 원문을 그대로 Alert 에 올리면 사용자에게
  // "no sender chain for group sg-a" 같은 문장이 간다 — 무슨 일이 났는지도, 다음에
  // 뭘 해야 하는지도 알 수 없다. 예전 코드가 정확히 그랬다.
  it('개발자용 원문 에러를 화면에 그대로 노출하지 않는다', async () => {
    mockInviteMember.mockRejectedValue(new Error('no sender chain for group sg-a'));
    const view = await render(<SecretE2eeGroupThread conversationId={ROOM} />);
    await requestInvite('carol');

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    const body = String(alertSpy.mock.calls[0][1]);
    expect(body).not.toContain('sender chain');
    expect(body).toContain('캐롤');
  });
});

// 초대는 ① 서버 멤버 추가 → ②봉인 → ③키 배포의 2단계 연산이다. ②③ 에서 던지면
// 그 사람은 **이미 서버 방 멤버**인데 키만 없다. 이걸 "초대 실패" 로 뭉개면 사용자는
// 안 들어갔다고 믿는데 실제로는 "방엔 있고 키는 없는 유령 멤버" 가 남는다.
describe('비밀 그룹 · 초대 실패를 단계별로 구분해 알린다', () => {
  it('②③ 실패(서버엔 추가됨)는 "초대 실패" 가 아니라 키 전달 실패로 알린다', async () => {
    mockInviteMember.mockRejectedValue(
      new NormalGroupInviteError(
        'key-distribution',
        ROOM,
        'carol',
        new Error('HTTP 500 sender_key_dist'),
      ),
    );
    const view = await render(<SecretE2eeGroupThread conversationId={ROOM} />);
    await requestInvite('carol');

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0][0]).toBe('Invited, but Key Delivery Failed');
    const body = String(alertSpy.mock.calls[0][1]);
    // 다음에 뭘 해야 하는지 + 다시 눌러도 중복 초대가 아니라는 것까지 말한다.
    expect(body).toContain('joined the chat, but');
    expect(body).toContain('once more');
    expect(body).not.toContain('HTTP 500');
  });

  it('① 이전 단계(내 키 미준비) 실패는 "안 들어갔다" 는 뜻으로 따로 알린다', async () => {
    mockInviteMember.mockRejectedValue(
      new NormalGroupInviteError('not-ready', ROOM, 'carol', new Error('no sender chain')),
    );
    const view = await render(<SecretE2eeGroupThread conversationId={ROOM} />);
    await requestInvite('carol');

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0][0]).toBe('Can’t Invite Yet');
    expect(String(alertSpy.mock.calls[0][1])).not.toContain('sender chain');
  });

  it('① 서버 초대 자체가 실패하면 "초대 실패" 로 알린다', async () => {
    mockInviteMember.mockRejectedValue(
      new NormalGroupInviteError('server-invite', ROOM, 'carol', new Error('HTTP 503 upstream')),
    );
    const view = await render(<SecretE2eeGroupThread conversationId={ROOM} />);
    await requestInvite('carol');

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0][0]).toBe('Invite Failed');
    expect(String(alertSpy.mock.calls[0][1])).not.toContain('503');
  });

  // 성공 응답인데 `delivered` 가 비어 있는 것과 ②③ 이 던진 것은 **같은 상태**다
  // (서버 방 멤버 · 키 없음). 두 경로가 다른 말을 하면 사용자는 같은 상황에서
  // 다른 안내를 받는다.
  it('delivered 가 빈 성공 응답도 ②③ 실패와 같은 문구로 알린다', async () => {
    mockInviteMember.mockResolvedValue({ delivered: [] });
    const view = await render(<SecretE2eeGroupThread conversationId={ROOM} />);
    await requestInvite('carol');

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0][0]).toBe('Invited, but Key Delivery Failed');
    expect(String(alertSpy.mock.calls[0][1])).toContain('once more');
  });
});

// K_author 가 회수되면(자석 뗌 · 방 나감 · 생존증명 만료) row 는 bodyText=null +
// lockedByAuthorId 로 온다. 이 분기가 빠지면 발신자 이름+시각만 있는 **빈 말풍선**이
// 그려져 잠금 상태가 사용자에게 전혀 전달되지 않는다 (2026-08-08 머지 감사에서 발견 —
// 비밀 1:1 에는 있던 분기가 그룹에만 없었다).
describe('비밀 그룹 · 잠긴 메시지 (K_author 회수)', () => {
  // ⚠️ 이 스위트의 환경은 이벤트 뒤 상태 갱신이 **동기로 flush 되지 않는다**
  // (act 미구성 · 위 초대 테스트들이 전부 findBy*/waitFor 를 쓰는 이유). 이벤트
  // 다음 단언은 반드시 findBy*/waitFor 로 기다린다 — 동기 getBy* 는 이전 트리를 본다.
  // placeholder 는 글자가 아니라 '눌러서 보기' 와 같은 모자이크 한 조각이다(2026-09-04).
  // 뜻은 접근성 라벨이 지고 있으므로, 그 라벨로 찾는다 — 화면에 글자가 없다고 해서
  // 이 단언을 지우면 "잠금이 전혀 안 보이는 빈 말풍선" 회귀를 다시 놓친다.
  it('잠긴 행은 빈 말풍선이 아니라 가림막 placeholder 를 그린다', async () => {
    mockHookState.messages = [lockedMessage(THEIRS_ID, 'bob')];
    const view = await render(<SecretE2eeGroupThread conversationId={ROOM} />);

    expect(await view.findByLabelText('Locked message')).toBeTruthy();
  });

  // 잠긴 행은 본문을 못 읽으므로 재봉인(수정)도 인용(답장)도 성립하지 않는다 —
  // 롱프레스가 메뉴를 열면 빈 본문에 대한 수정/공감이 가능해져 버린다.
  it('잠긴 행은 롱프레스해도 액션 메뉴가 열리지 않는다', async () => {
    mockHookState.messages = [lockedMessage(MINE_ID, 'alice')];
    const view = await render(<SecretE2eeGroupThread conversationId={ROOM} />);

    fireEvent(await view.findByLabelText('Locked message'), 'longPress');

    // 열리지 **않음**을 보는 부정 단언이라, 열릴 시간을 실제로 준 뒤 확인한다 —
    // 바로 확인하면 "아직 안 열렸을 뿐" 인 상태로도 통과해 버린다(위 flush 규율).
    await waitFor(() => expect(view.queryByTestId('secret-group-e2ee-input')).not.toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(view.queryByTestId('secret-group-msg-action-backdrop')).toBeNull();
  });

  it('안 잠긴 내 텍스트는 롱프레스로 메뉴가 열린다 (게이트가 과하게 막지 않는다)', async () => {
    mockHookState.messages = [textMessage(MINE_ID, 'alice')];
    const view = await render(<SecretE2eeGroupThread conversationId={ROOM} />);

    fireEvent(await view.findByText('안녕'), 'longPress');

    expect(await view.findByTestId('secret-group-msg-action-backdrop')).toBeTruthy();
  });
});

// `useSecretGroup` 의 파이프라인 미준비 fallback(`noopSendMessage`)은 throw 가 아니라
// 빈 messageId('')를 **정상 반환**한다. 검사하지 않으면 입력창은 이미 비워진 뒤라
// 사용자가 친 글이 아무 표시 없이 증발한다 (재로그인 크립토 재부팅 · vault 미오픈에서
// 실제로 타는 경로 · 비밀 1:1 은 이미 방어하고 있었다).
describe('비밀 그룹 · 전송 미준비 (빈 messageId)', () => {
  // ⚠️ changeText 의 setState 는 동기로 flush 되지 않는다(위 flush 규율). 입력값이
  // 트리에 반영된 것을 **확인한 뒤** 보내기를 눌러야 handleSend 가 옛 빈 입력을 보고
  // 조용히 return 하는 오탐을 피한다.
  it('빈 id 가 돌아오면 전송 실패를 알리고 입력을 되돌린다', async () => {
    mockSendMessage.mockImplementation(async () => '');
    const view = await render(<SecretE2eeGroupThread conversationId={ROOM} />);

    fireEvent.changeText(await view.findByTestId('secret-group-e2ee-input'), '안 나갈 글');
    await waitFor(() =>
      expect(view.getByTestId('secret-group-e2ee-input').props.value).toBe('안 나갈 글'),
    );
    fireEvent.press(view.getByTestId('secret-group-e2ee-send'));

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0][0]).toBe('Send Failed');
    expect(String(alertSpy.mock.calls[0][1])).toContain('isn’t ready yet');
    // 입력 복원 — 이미 비운 입력창에 사용자가 친 글을 되돌린다.
    await waitFor(() =>
      expect(view.getByTestId('secret-group-e2ee-input').props.value).toBe('안 나갈 글'),
    );
  });

  it('정상 전송이면 알리지 않고 입력만 비운다', async () => {
    const view = await render(<SecretE2eeGroupThread conversationId={ROOM} />);

    fireEvent.changeText(await view.findByTestId('secret-group-e2ee-input'), '나갈 글');
    await waitFor(() =>
      expect(view.getByTestId('secret-group-e2ee-input').props.value).toBe('나갈 글'),
    );
    fireEvent.press(view.getByTestId('secret-group-e2ee-send'));

    await waitFor(() => expect(mockSendMessage).toHaveBeenCalled());
    await waitFor(() => expect(view.getByTestId('secret-group-e2ee-input').props.value).toBe(''));
    expect(alertSpy).not.toHaveBeenCalled();
  });
});

// 편집창의 초기값은 `target.bodyText` **원문**이다(SignalMessageActionMenu). 답장
// sentinel(`\x1EREPLY\x1E{…}` JSON)이 수정 대상이 되면 사용자에게 날 JSON 이 보이고,
// 저장하면 그 문자열이 그대로 재봉인·브로드캐스트되어 인용 규약이 깨진다. 비밀 1:1 의
// 4중 가드(media sentinel · media_ref · reply · card)와 같은 판정이어야 한다.
describe('비밀 그룹 · 수정 가능 판정', () => {
  it('답장 메시지에는 수정 버튼이 없다 (삭제는 계속 가능)', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { encodeReplyBodyText } = require('@/features/chats/normal-reply-body-codec') as {
      encodeReplyBodyText: (quote: unknown, text: string) => string;
    };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { quoteFromMessage } = require('@/features/chats/reply-view-model') as {
      quoteFromMessage: (msg: NormalGroupMessage) => unknown;
    };
    const quote = quoteFromMessage(textMessage(THEIRS_ID, 'bob'));
    mockHookState.messages = [
      { ...textMessage(MINE_ID, 'alice'), bodyText: encodeReplyBodyText(quote, '답글 본문') },
    ];
    const view = await render(<SecretE2eeGroupThread conversationId={ROOM} />);

    fireEvent(await view.findByText('답글 본문'), 'longPress');

    // 메뉴가 뜬 commit 을 기다린 뒤(수정 버튼 부재는 부정 단언이라 동기로 보면 오탐)
    // 같은 트리에서 버튼 구성을 본다.
    expect(await view.findByTestId('secret-group-msg-action-backdrop')).toBeTruthy();
    expect(await view.findByTestId('secret-group-msg-action-delete-self')).toBeTruthy();
    expect(view.queryByTestId('secret-group-msg-action-edit')).toBeNull();
  });

  // 2026-10-15 에 Edit 을 뺐다가 2026-10-18 사용자 지시로 되살렸다.
  it('내 평문 텍스트에는 수정 버튼이 있다', async () => {
    mockHookState.messages = [textMessage(MINE_ID, 'alice')];
    const view = await render(<SecretE2eeGroupThread conversationId={ROOM} />);

    fireEvent(await view.findByText('안녕'), 'longPress');

    expect(await view.findByTestId('secret-group-msg-action-edit')).toBeTruthy();
  });
});

// 미디어류 말풍선은 자체 Pressable 이 제스처를 삼킨다 — `onLongPress` 를 forward 하지
// 않으면 사진·동영상 메시지만 공감/삭제 메뉴를 어떤 경로로도 못 연다 (텍스트만 됐다).
describe('비밀 그룹 · 미디어 말풍선 롱프레스 forward', () => {
  it('미디어 말풍선에 onLongPress 가 전달된다 (내 것 · 남의 것 모두)', async () => {
    await render(<SecretE2eeGroupThread conversationId={ROOM} />);

    await waitFor(() => expect(mockMediaBubbleProps.length).toBeGreaterThanOrEqual(2));
    expect(typeof propsFor(MINE_ID).onLongPress).toBe('function');
    expect(typeof propsFor(THEIRS_ID).onLongPress).toBe('function');
  });
});

// 받은 '비밀채팅 바로가기' 카드 — `BubbleBody` 는 `onOpenSecretShortcut` 을 받을 때만
// 카드를 Pressable(testID secret-shortcut-card)로 감싼다. 안 넘기면 카드는 그려지기만
// 하고 눌러도 아무 일도 없다 (일반방에서 전달돼 온 카드가 죽는다).
describe('비밀 그룹 · 받은 비밀채팅 바로가기 카드', () => {
  it('카드가 탭 가능한 Pressable 로 배선된다', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { buildSecretShortcutCardBody } = require('@/features/chats/chat-card') as {
      buildSecretShortcutCardBody: () => string;
    };
    mockHookState.messages = [
      { ...textMessage(THEIRS_ID, 'bob'), bodyText: buildSecretShortcutCardBody() },
    ];
    const view = await render(<SecretE2eeGroupThread conversationId={ROOM} />);

    expect(await view.findByTestId('secret-shortcut-card')).toBeTruthy();
  });
});

// 비밀 그룹도 서버에 방이 있다(`POST /conversations/group` · sg_ 접두) — 공지는 일반
// 그룹과 **같은 REST** 를 탄다. `GroupNoticeBar` 가 죽은 평문 스레드에만 붙어 있어서
// 여기서는 공지를 등록해도 방 안에서 볼 방법이 없었다.

describe('비밀 그룹 · 머리말 제목', () => {
  it('자물쇠는 아이콘 하나뿐이다 — 제목 문자열에 🔒 를 또 붙이지 않는다', async () => {
    const view = await render(<SecretE2eeGroupThread conversationId={ROOM} />);
    expect(view.getByTestId('chat-header-secret')).toBeTruthy();
    expect(view.getByText('비밀팟')).toBeTruthy();
    expect(view.queryByText('🔒 비밀팟')).toBeNull();
  });
});

/**
 * 스레드의 큰 동영상 뷰어 배선. 호스트나 messageId 가 빠져도 줄은 자기 모달로 조용히 열리므로,
 * "대표 행이 바뀌어도 남는다" 까지 봐야 배선이 빠진 것을 잡는다.
 */
describe('비밀 그룹 · 큰 동영상 뷰어', () => {
  const videoId = (n: number) => n.toString(16).padStart(32, '0');
  const video = (n: number): NormalGroupMessage => ({
    messageId: videoId(n),
    groupId: ROOM,
    senderId: 'bob',
    timestamp: Date.UTC(2026, 7, 5, 9, 0, n),
    status: 'sent',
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
  const ui = () => <SecretE2eeGroupThread conversationId={ROOM} />;

  it('묶음에 새 항목이 와 대표 행이 바뀌어도 뷰어가 남고, 그 메시지가 잠기면 닫힌다', async () => {
    // 첫 장만 도착한 동안은 묶음 없이 말풍선 하나로 그려진다.
    mockHookState.messages = [video(1)];
    const view = await render(ui());
    fireEvent.press(await view.findByTestId('large-video-bubble'));
    await waitFor(() => expect(view.getAllByTestId('large-video-viewer')).toHaveLength(1));

    mockHookState.messages = [video(1), video(2), video(3)];
    await view.rerender(ui());
    await view.findByTestId(`secret-bundle-row-${videoId(3)}`);
    expect(view.getAllByTestId('large-video-viewer')).toHaveLength(1);

    mockHookState.messages = [lockedMessage(videoId(1), 'bob'), video(2), video(3)];
    await view.rerender(ui());
    await waitFor(() => expect(view.queryByTestId('large-video-viewer')).toBeNull());
  });
});
