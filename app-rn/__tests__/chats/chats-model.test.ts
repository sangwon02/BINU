import {
  formatTimeLabel,
  parseConversationList,
  parseMessageRequests,
  toConversationRow,
  withPeerDisplayTitle,
} from '@/features/chats/chats-model';

const base = {
  conversation_id: 'c1',
  type: 'normal',
  participant_user_ids: ['alice', 'bob'],
  unread_count: 0,
};

describe('toConversationRow', () => {
  it('uses the title when present', () => {
    const row = toConversationRow({ ...base, title: 'Team' });
    expect(row.title).toBe('Team');
  });

  it('falls back to other participants, then conversation id', () => {
    expect(toConversationRow({ ...base, title: null }, 'alice').title).toBe('bob');
    expect(toConversationRow({ ...base, title: null, participant_user_ids: [] }).title).toBe('c1');
  });

  it('maps preview, unread, secret flag and time', () => {
    const row = toConversationRow({
      ...base,
      type: 'SECRET',
      last_message_preview: 'hi',
      last_message_at: '2026-06-24T15:24:00Z',
      unread_count: 3,
    });
    // 비밀방 프리뷰는 서버의 암호문 자리표시자 대신 고정 안내 문구로 교체된다.
    expect(row.preview).toBe('This is a secured message room.');
    expect(row.unreadCount).toBe(3);
    expect(row.isSecret).toBe(true);
    // 오늘이 아닌 날짜라 대문자 날짜 라벨이 된다(오늘이면 HH:MM) — 두 갈래의
    // 경계와 타임존 변환은 formatTimeLabel 전용 테스트가 검증한다.
    expect(row.timeLabel).toMatch(/^[A-Z]{3} \d{2}, \d{4}$/);
  });

  it('normal rooms keep the server preview text', () => {
    const row = toConversationRow({ ...base, last_message_preview: 'hi' });
    expect(row.preview).toBe('hi');
  });

  it('shows the original filename, not the MEDIA payload, for normal and group rooms', () => {
    const media = '\x1EMEDIA\x1E' + JSON.stringify({ body: 'opaque', filename: '보고서.pdf.binu' });
    expect(toConversationRow({ ...base, last_message_preview: media }).preview).toBe('보고서.pdf');
    expect(toConversationRow({ ...base, type: 'group', last_message_preview: media }).preview).toBe(
      '보고서.pdf',
    );
    expect(
      toConversationRow({ ...base, last_message_preview: 'MEDIA{"body":"opaque"}' }).preview,
    ).toBe('File');
    expect(
      toConversationRow({ ...base, last_message_preview: '\x1EMEDIA\x1Enot-json' }).preview,
    ).toBe('File');
  });

  // 비밀 1:1 은 같은 상대와도 방이 여러 개 생긴다 — 목록에서 "내가 만든 방" 을
  // 가르는 유일한 값이라 owner_username 매핑이 끊기면 배지가 통째로 사라진다.
  it('maps the room owner and whether it is mine (case-insensitive)', () => {
    const mine = toConversationRow({ ...base, type: 'secret', owner_username: 'Alice' }, 'alice');
    expect(mine.ownerUsername).toBe('Alice');
    expect(mine.isOwnedByMe).toBe(true);

    const theirs = toConversationRow({ ...base, type: 'secret', owner_username: 'bob' }, 'alice');
    expect(theirs.ownerUsername).toBe('bob');
    expect(theirs.isOwnedByMe).toBe(false);
  });

  it('owner 를 안 내려주는 방(일반 1:1 / 구버전 서버)은 null + isOwnedByMe=false', () => {
    const row = toConversationRow(base, 'alice');
    expect(row.ownerUsername).toBeNull();
    expect(row.isOwnedByMe).toBe(false);
  });

  // secret_visible 은 filterChatRows 의 레거시 패리티 숨김(`false` 만 숨김)의
  // 입력이다 — 매핑이 끊기면 필터가 영원히 no-op 이 된다.
  it('secret_visible 을 그대로 실어 나른다 (미전달은 null)', () => {
    expect(
      toConversationRow({ ...base, type: 'secret', secret_visible: false }).secretVisible,
    ).toBe(false);
    expect(toConversationRow({ ...base, type: 'secret', secret_visible: true }).secretVisible).toBe(
      true,
    );
    expect(toConversationRow({ ...base, type: 'secret' }).secretVisible).toBeNull();
  });
});

/**
 * 2026-10-27 — 친구가 아닌 사람이 먼저 보낸 1:1 은 로컬 요약 제목이 내부 아이디 그대로다.
 * 화면 층이 리졸버(`useUserDisplayName`)를 넘겨 닉네임으로 바꾼다.
 */
describe('withPeerDisplayTitle', () => {
  const names: Record<string, string> = { u0stranger01: '낯선이', bob: '밥형' };
  const resolve = (username: string) => names[username] ?? username;
  // 로컬 1:1 행 모양 — conversation_id = 상대 username, 제목 = 상대 username.
  const direct = (peer: string, type = 'normal') =>
    toConversationRow(
      {
        conversation_id: peer,
        type,
        title: peer,
        participant_user_ids: ['alice', peer],
        unread_count: 0,
      },
      'alice',
    );

  it('1:1 제목이 상대 아이디 그대로면 표시명으로 바꾼다', () => {
    expect(withPeerDisplayTitle(direct('u0stranger01'), resolve).title).toBe('낯선이');
  });

  it('비밀 1:1 도 같다', () => {
    expect(withPeerDisplayTitle(direct('u0stranger01', 'secret'), resolve).title).toBe('낯선이');
  });

  it('이미 닉네임 제목이면 그대로 둔다', () => {
    const row = toConversationRow(
      { ...base, conversation_id: 'bob', title: '밥', participant_user_ids: ['alice', 'bob'] },
      'alice',
    );
    expect(withPeerDisplayTitle(row, resolve)).toBe(row);
  });

  it('리졸버도 못 찾으면 같은 행(같은 참조)을 돌려준다', () => {
    const row = direct('u0nobody0000');
    expect(withPeerDisplayTitle(row, resolve)).toBe(row);
  });

  it('그룹 · 비밀 그룹은 손대지 않는다', () => {
    const group = toConversationRow(
      {
        conversation_id: 'g_0123456789',
        type: 'group',
        title: 'bob',
        participant_user_ids: ['alice', 'bob'],
        unread_count: 0,
      },
      'alice',
    );
    expect(withPeerDisplayTitle(group, resolve)).toBe(group);
    const secretGroup = toConversationRow(
      {
        conversation_id: 'sg_0123456789',
        type: 'group',
        title: 'bob',
        participant_user_ids: ['alice', 'bob'],
        unread_count: 0,
      },
      'alice',
    );
    expect(withPeerDisplayTitle(secretGroup, resolve)).toBe(secretGroup);
  });
});

describe('formatTimeLabel', () => {
  it('오늘 온 대화는 기기 로컬 24시간 HH:MM, 빈/깨진 값은 빈 문자열', () => {
    // 값이 아니라 포맷만 검증 — 기기/CI 타임존과 무관하게 안정적(formatMessageTime 과 동일 규율).
    const iso = '2026-06-24T09:05:00Z';
    expect(formatTimeLabel(iso, new Date(iso))).toMatch(/^\d{2}:\d{2}$/);
    expect(formatTimeLabel(null)).toBe('');
    expect(formatTimeLabel('not-a-date')).toBe('');
  });

  it('converts UTC to the device-local timezone (offset applied, not the raw UTC HH:MM)', () => {
    // UTC 09:05 를 기기 로컬로 변환한다. UTC 기기가 아닌 이상 05분은 유지되고 시(hour)만
    // 오프셋만큼 이동한다 — KST(UTC+9)면 18:05. 정확한 검증: new Date 로컬 변환과 일치.
    const iso = '2026-06-24T09:05:00Z';
    const d = new Date(iso);
    const expected = `${d.getHours().toString().padStart(2, '0')}:${d
      .getMinutes()
      .toString()
      .padStart(2, '0')}`;
    expect(formatTimeLabel(iso, d)).toBe(expected);
  });

  /**
   * 2026-08 리디자인 목업: 오늘이 아니면 시각 대신 `AUG 22, 2026`.
   *
   * `now` 를 넣어 "오늘" 을 고정한다 — 안 넣으면 이 테스트가 하루 지나면서 색이
   * 바뀌는(오늘→어제) 시한폭탄이 된다.
   */
  it('어제 이전 대화는 대문자 날짜 — 일(day)은 두 자리로 채운다', () => {
    // 로컬 시각으로 만들어야 기기 타임존에 상관없이 "며칠 전" 이 유지된다.
    const now = new Date(2026, 7, 23, 9, 41);
    expect(formatTimeLabel(new Date(2026, 7, 22, 17, 21).toISOString(), now)).toBe('AUG 22, 2026');
    expect(formatTimeLabel(new Date(2026, 7, 3, 8, 4).toISOString(), now)).toBe('AUG 03, 2026');
    expect(formatTimeLabel(new Date(2025, 11, 3, 21, 37).toISOString(), now)).toBe('DEC 03, 2025');
  });

  it('같은 날짜라도 해가 다르면 날짜로 떨어진다', () => {
    const now = new Date(2026, 7, 23, 9, 41);
    expect(formatTimeLabel(new Date(2025, 7, 23, 9, 41).toISOString(), now)).toBe('AUG 23, 2025');
  });
});

describe('parseConversationList (per-item safeParse)', () => {
  it('keeps valid items and skips malformed ones without throwing', () => {
    const raw = [
      { conversation_id: 'c1', type: 'normal' },
      { nope: true },
      { conversation_id: 'c2', type: 'secret', unread_count: 2 },
    ];
    const list = parseConversationList(raw);
    expect(list.map((c) => c.conversation_id)).toEqual(['c1', 'c2']);
  });

  it('returns [] for non-array input', () => {
    expect(parseConversationList(null)).toEqual([]);
    expect(parseConversationList({})).toEqual([]);
  });
});

describe('parseMessageRequests (per-item safeParse — unknown kinds skipped)', () => {
  it('keeps well-formed requests and drops unknown-shaped items', () => {
    const raw = [
      { id: 'r1', title: 'Carol', preview: 'wants to chat' },
      { kind: 'mystery', foo: 1 },
      { id: 'r2', title: 'Dave' },
    ];
    const reqs = parseMessageRequests(raw);
    expect(reqs.map((r) => r.id)).toEqual(['r1', 'r2']);
    expect(reqs[1].preview).toBe(''); // defaulted
  });

  it('returns [] for non-array input', () => {
    expect(parseMessageRequests(undefined)).toEqual([]);
  });
});
