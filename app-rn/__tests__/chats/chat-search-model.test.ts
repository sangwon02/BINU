import type { ConversationSummary } from '@/api/schemas/conversations';
import type { FriendSummary } from '@/api/schemas/friends';
import {
  buildSearchResults,
  hasAnyResults,
  MATCH_SOURCE,
  matchConversations,
  matchFriends,
  sortMessageMatches,
  type MessageMatch,
} from '@/features/chats/chat-search-model';
import { encodeReplyBodyText } from '@/features/chats/normal-reply-body-codec';
import { encodeTtlBodyText } from '@/features/chats/normal-ttl-body-codec';

function friend(over: Partial<FriendSummary> & { user_id: string }): FriendSummary {
  return {
    user_id: over.user_id,
    username: over.username ?? over.user_id,
    nickname: over.nickname ?? over.user_id,
    profile_image_url: null,
    is_favorite: false,
    is_online: false,
  };
}

function convo(
  over: Partial<ConversationSummary> & { conversation_id: string },
): ConversationSummary {
  return {
    conversation_id: over.conversation_id,
    type: over.type ?? 'normal',
    title: over.title ?? '',
    participant_user_ids: [],
    last_message_preview: over.last_message_preview ?? null,
    last_message_at: over.last_message_at ?? null,
    unread_count: 0,
    receipt_status: null,
    lock_state: null,
    secret_visible: null,
  };
}

describe('matchFriends', () => {
  const friends = [
    friend({ user_id: 'u1', username: 'alice', nickname: '앨리스' }),
    friend({ user_id: 'u2', username: 'bob', nickname: '밥' }),
  ];

  it('matches nickname or username, case-insensitive', () => {
    expect(matchFriends(friends, 'ALI').map((f) => f.user_id)).toEqual(['u1']);
    expect(matchFriends(friends, '밥').map((f) => f.user_id)).toEqual(['u2']);
  });

  it('returns [] for a blank query', () => {
    expect(matchFriends(friends, '')).toEqual([]);
    expect(matchFriends(friends, '   ')).toEqual([]);
  });

  it('returns [] when nothing matches', () => {
    expect(matchFriends(friends, 'zzz')).toEqual([]);
  });
});

describe('matchConversations', () => {
  const convos = [
    convo({
      conversation_id: 'n1',
      type: 'normal',
      title: 'Team',
      last_message_preview: 'hello world',
    }),
    convo({
      conversation_id: 's1',
      type: 'secret',
      title: 'Secret',
      last_message_preview: 'world secret',
    }),
  ];

  it('matches conversation title or last-message preview', () => {
    expect(
      matchConversations(convos, 'team', { includeSecret: true }).map((m) => m.conversationId),
    ).toEqual(['n1']);
    expect(
      matchConversations(convos, 'hello', { includeSecret: true }).map((m) => m.conversationId),
    ).toEqual(['n1']);
  });

  it('excludes secret conversations when the module is not ready (fail-closed)', () => {
    // "world" matches both, but the secret one is gated out.
    expect(
      matchConversations(convos, 'world', { includeSecret: false }).map((m) => m.conversationId),
    ).toEqual(['n1']);
    expect(
      matchConversations(convos, 'world', { includeSecret: true }).map((m) => m.conversationId),
    ).toEqual(['n1', 's1']);
  });

  it('flags secret matches and carries snippet + timestamp', () => {
    const [m] = matchConversations(convos, 'secret', { includeSecret: true });
    expect(m.conversationId).toBe('s1');
    expect(m.isSecret).toBe(true);
    // 2026-08 목업: 스니펫은 **걸린 글자**다. 여기서는 제목('Secret')이 걸렸다 —
    // 예전엔 무엇이 걸렸든 마지막 미리보기를 그대로 실어 보내서, 결과 행이
    // 검색어가 없는 문장을 보여 주는 경우가 있었다.
    expect(m.snippet).toBe('Secret');
    expect(m.source).toBe(MATCH_SOURCE.title);
  });

  it('제목에 없으면 **로컬 대화**에서 찾고, 그 메시지를 스니펫으로 준다', () => {
    // 스펙 "채팅 내용 기반 검색" — 마지막 메시지 한 줄이 아니라 남아 있는 대화를 훑는다.
    const index = {
      n1: [{ bodyText: '지난주에 QWERTYABCD 라고 했었지' }, { bodyText: '응 알겠어' }],
    };
    const [m] = matchConversations(convos, 'qwerty', { includeSecret: true, index });

    expect(m.conversationId).toBe('n1');
    expect(m.snippet).toBe('지난주에 QWERTYABCD 라고 했었지');
    expect(m.source).toBe(MATCH_SOURCE.message);
  });

  it('같은 말이 여러 번 오갔으면 **가장 최근** 메시지를 준다', () => {
    const index = { n1: [{ bodyText: '옛날 ABC' }, { bodyText: '최근 ABC' }] };
    const [m] = matchConversations(convos, 'abc', { includeSecret: true, index });

    expect(m.snippet).toBe('최근 ABC');
  });

  it('색인이 없으면 예전처럼 제목 + 마지막 미리보기만 본다', () => {
    // 색인은 화면이 비동기로 만든다 — 아직 안 왔을 때도 검색은 돌아야 한다.
    expect(matchConversations(convos, 'hello', { includeSecret: true })).toHaveLength(1);
    expect(matchConversations(convos, '지난주', { includeSecret: true })).toEqual([]);
  });

  it('DRM 파일명을 마지막 미리보기와 로컬 색인에서 검색하되 봉투 원문은 숨긴다', () => {
    const media = '\x1EMEDIA\x1E' + JSON.stringify({ body: 'opaque', filename: '계약서.pdf.binu' });
    const wrapped = encodeTtlBodyText(
      5,
      encodeReplyBodyText({ messageId: 'm1', senderId: 'alice', snippet: '인용' }, media),
    );
    const room = convo({ conversation_id: 'n2', title: '업무방', last_message_preview: wrapped });

    expect(matchConversations([room], '계약서', { includeSecret: true })[0]?.snippet).toBe(
      '계약서.pdf',
    );
    expect(
      matchConversations([convo({ ...room, last_message_preview: null })], '계약서', {
        includeSecret: true,
        index: { n2: [{ bodyText: wrapped }] },
      })[0]?.snippet,
    ).toBe('계약서.pdf');
    expect(matchConversations([room], 'quote', { includeSecret: true })).toEqual([]);
    expect(matchConversations([room], '.binu', { includeSecret: true })).toEqual([]);
  });

  it('returns [] for a blank query', () => {
    expect(matchConversations(convos, '  ', { includeSecret: true })).toEqual([]);
  });

  it('sd_ 방은 type 이 secret 이 아니어도 비밀로 본다 — id 접두가 정본', () => {
    // ⚠️ 회귀 (2026-08-22 실측): 바로 아래 비밀 그룹은 이미 접두로 보걱해 둥는데
    // 비밀 1:1(sd_)은 빼먹었다. 결과는 fail-open 이 둘:
    //   1. 모듈이 꺼져 있어도 비밀 1:1 미리보기가 검색에 노출된다.
    //   2. 그 결과를 누르면 isSecret=false 로 라우트가 직려 **일반 1:1 스레드**가
    //      뜼고, 거기서는 방 id 가 상대 id 로 취급돼 `GET /prekeys/sd_...` 404 로
    //      전송이 죽는다(받는 건 된다).
    const withDirect = [
      convo({
        conversation_id: 'sd_c4fa3cef349bbe7ad46ea7db20c5407aa3b2bcd6844fd875c4631e9c55f39d5b',
        // 서버가 비밀 1:1 을 이 타입으로 내려주는 경우를 그대로 재현한다.
        type: 'normal',
        title: 'Quiet',
        last_message_preview: 'world hush',
      }),
    ];
    const [m] = matchConversations(withDirect, 'world', { includeSecret: true });
    expect(m.isSecret).toBe(true);
    // fail-closed 도 같이 산다 — 모듈이 꺼져 있으면 아예 안 나와야 한다.
    expect(matchConversations(withDirect, 'world', { includeSecret: false })).toEqual([]);
  });
});

describe('buildSearchResults', () => {
  const friends = [friend({ user_id: 'u1', username: 'alice' })];
  const convos = [
    convo({ conversation_id: 's1', type: 'secret', last_message_preview: 'alice secret' }),
  ];

  it('combines friend + message matches and gates secret on moduleReady', () => {
    const ready = buildSearchResults('alice', friends, convos, { moduleReady: true });
    expect(ready.matchedFriends.map((f) => f.user_id)).toEqual(['u1']);
    expect(ready.matchedMessages.map((m) => m.conversationId)).toEqual(['s1']);

    const notReady = buildSearchResults('alice', friends, convos, { moduleReady: false });
    expect(notReady.matchedFriends.map((f) => f.user_id)).toEqual(['u1']); // friends always searchable
    expect(notReady.matchedMessages).toEqual([]); // secret body gated out
  });
});

describe('sortMessageMatches — 일치도 기준 정렬', () => {
  function match(over: Partial<MessageMatch> & { snippet: string }): MessageMatch {
    return {
      conversationId: over.snippet,
      title: over.title ?? '방',
      source: over.source ?? MATCH_SOURCE.message,
      isSecret: false,
      isSecretGroup: false,
      matchedAt: null,
      ...over,
    };
  }

  it('목업이 ABC 로 검색해 그린 순서 그대로다', () => {
    // 앞부분·짧음 → 앞부분·김 → 중간 → 중간·김
    const sorted = sortMessageMatches(
      [
        match({ snippet: 'QWERTYABCD' }),
        match({ snippet: 'AB ABCD' }),
        match({ snippet: 'ABCDEFG' }),
        match({ snippet: 'ABCD' }),
      ],
      'ABC',
    );

    expect(sorted.map((m) => m.snippet)).toEqual(['ABCD', 'ABCDEFG', 'AB ABCD', 'QWERTYABCD']);
  });

  it('방 이름이 걸린 방이 그 말이 오간 방보다 위다', () => {
    const sorted = sortMessageMatches(
      [
        match({ snippet: 'ABC 라고 말했어', source: MATCH_SOURCE.message }),
        match({ snippet: 'ABC 팀방', source: MATCH_SOURCE.title }),
      ],
      'ABC',
    );

    expect(sorted[0].source).toBe(MATCH_SOURCE.title);
  });

  it('원본 배열을 제자리 정렬하지 않는다', () => {
    const input = [match({ snippet: 'ZABC' }), match({ snippet: 'ABC' })];
    const sorted = sortMessageMatches(input, 'ABC');

    expect(input.map((m) => m.snippet)).toEqual(['ZABC', 'ABC']);
    expect(sorted.map((m) => m.snippet)).toEqual(['ABC', 'ZABC']);
  });
});

describe('hasAnyResults', () => {
  it('is true when either bucket is non-empty', () => {
    expect(hasAnyResults({ query: 'x', matchedFriends: [], matchedMessages: [] })).toBe(false);
    expect(
      hasAnyResults({
        query: 'x',
        matchedFriends: [friend({ user_id: 'u1' })],
        matchedMessages: [],
      }),
    ).toBe(true);
  });
});
