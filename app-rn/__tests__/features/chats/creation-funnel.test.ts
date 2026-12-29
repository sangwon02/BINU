import type { FriendSummary } from '@/api/schemas/friends';
import {
  clampGroupTitle,
  directGroupPeople,
  GROUP_TITLE_MAX,
  groupAddFriendsRoute,
  groupNameRoute,
  isSecretMode,
  parseMembersParam,
  prefilledGroupTitle,
  selectContactsRoute,
} from '@/features/chats/creation-funnel';
import { NEW_CONVERSATION_MODE } from '@/features/chats/new-conversation';

/**
 * 생성 퍼널의 순수 조각들. 화면 없이 지킬 수 있는 것은 여기서 지킨다 — 특히
 * `members` 왕복(쓰기 → 읽기)은 쉼표·인코딩 때문에 조용히 어긋나기 쉽다.
 */

describe('selectContactsRoute', () => {
  it('시트의 두 줄이 각각 제 모드로 간다', () => {
    expect(selectContactsRoute(NEW_CONVERSATION_MODE.normal)).toBe('/friend-picker/normal');
    expect(selectContactsRoute(NEW_CONVERSATION_MODE.secret)).toBe('/friend-picker/secret');
  });
});

describe('groupNameRoute ↔ parseMembersParam', () => {
  it('쓴 그대로 읽힌다', () => {
    const href = groupNameRoute(['bob', 'carol'], false);
    expect(href).toBe('/new-group?members=bob%2Ccarol');

    const query = String(href).split('members=')[1] as string;
    expect(parseMembersParam(decodeURIComponent(query))).toEqual(['bob', 'carol']);
  });

  it('비밀 퍼널은 secret=1 을 달고 간다 — sg_ 접두 파생의 유일한 신호다', () => {
    expect(groupNameRoute(['bob', 'carol'], true)).toBe('/new-group?members=bob%2Ccarol&secret=1');
  });

  it('members 가 없으면 빈 배열 — 이름 걸음이 아니라 예전 단독 진입이다', () => {
    expect(parseMembersParam(undefined)).toEqual([]);
    expect(parseMembersParam('')).toEqual([]);
    expect(parseMembersParam('   ')).toEqual([]);
  });

  it('빈 조각은 버린다 — 멤버 하나가 빈 문자열이면 서버가 400 을 던진다', () => {
    expect(parseMembersParam('bob,,carol,')).toEqual(['bob', 'carol']);
    expect(parseMembersParam(' bob , carol ')).toEqual(['bob', 'carol']);
  });
});

describe('isSecretMode', () => {
  it('secret 만 비밀이다', () => {
    expect(isSecretMode(NEW_CONVERSATION_MODE.secret)).toBe(true);
    expect(isSecretMode(NEW_CONVERSATION_MODE.normal)).toBe(false);
  });
});

describe('groupNameRoute · title', () => {
  /** expo-router 가 하듯 쿼리를 풀어 읽는다. */
  function titleOf(href: unknown): string | null {
    return new URLSearchParams(String(href).split('?')[1]).get('title');
  }

  it('title 을 안 주면 예전과 글자까지 같다', () => {
    expect(groupNameRoute(['bob'], false)).toBe('/new-group?members=bob');
    expect(groupNameRoute(['bob'], true)).toBe('/new-group?members=bob&secret=1');
    expect(groupNameRoute(['bob'], false, undefined)).toBe('/new-group?members=bob');
  });

  it('빈 title 은 파라미터를 달지 않는다', () => {
    expect(groupNameRoute(['bob'], false, '')).toBe('/new-group?members=bob');
    expect(groupNameRoute(['bob'], false, '   ')).toBe('/new-group?members=bob');
  });

  it('title 은 인코딩돼 실리고 members · secret 을 건드리지 않는다', () => {
    expect(groupNameRoute(['bob', 'carol'], false, 'Bob, Carol')).toBe(
      '/new-group?members=bob%2Ccarol&title=Bob%2C%20Carol',
    );
    expect(groupNameRoute(['bob', 'carol'], true, 'Bob, Carol')).toBe(
      '/new-group?members=bob%2Ccarol&secret=1&title=Bob%2C%20Carol',
    );
  });

  it('닉네임의 특수문자가 쿼리를 깨지 않는다', () => {
    const title = '지수 & 민수=#1? 100%+😀';
    const href = groupNameRoute(['bob', 'carol'], true, title);

    expect(titleOf(href)).toBe(title);
    expect(String(href)).toContain('&secret=1');
  });
});

describe('prefilledGroupTitle', () => {
  it('이름을 쉼표로 잇는다', () => {
    expect(prefilledGroupTitle(['밥', '캐롤', 'Dave'])).toBe('밥, 캐롤, Dave');
  });

  it('제한 길이에 딱 맞으면 그대로 둔다', () => {
    const names = ['가'.repeat(14), '나'.repeat(14)];
    expect(prefilledGroupTitle(names)).toBe(`${'가'.repeat(14)}, ${'나'.repeat(14)}`);
    expect(prefilledGroupTitle(names)).toHaveLength(GROUP_TITLE_MAX);
  });

  it('길면 제한 길이로 자른다', () => {
    const title = prefilledGroupTitle(['가'.repeat(20), '나'.repeat(20)]);
    expect(title).toBe(`${'가'.repeat(20)}, ${'나'.repeat(8)}`);
    expect(title).toHaveLength(GROUP_TITLE_MAX);
  });

  it('구분자 한가운데서 잘려도 끝에 쉼표 · 공백이 남지 않는다', () => {
    // 쉼표 뒤 공백이 31번째 — 그냥 자르면 "…,"
    expect(prefilledGroupTitle(['가'.repeat(14), '나'.repeat(14), '다'])).toBe(
      `${'가'.repeat(14)}, ${'나'.repeat(14)}`,
    );
    expect(prefilledGroupTitle(['가'.repeat(14), '나'.repeat(13), '다다'])).toBe(
      `${'가'.repeat(14)}, ${'나'.repeat(13)}`,
    );
    // 쉼표 뒤에서 잘리는 자리 — 그냥 자르면 "…, "
    expect(prefilledGroupTitle(['가'.repeat(28), '나'])).toBe('가'.repeat(28));
  });

  it('이모지를 반으로 자르지 않는다 — 깨진 글자는 경로를 만들 때 URIError 를 던진다', () => {
    const title = prefilledGroupTitle([`${'가'.repeat(29)}😀`, '나']);

    expect(title).toBe('가'.repeat(29));
    expect(() => groupNameRoute(['bob', 'carol'], false, title)).not.toThrow();
  });
});

describe('clampGroupTitle', () => {
  it('빈 값은 빈 값이다', () => {
    expect(clampGroupTitle('')).toBe('');
  });

  it('짧은 이름의 끝 글자는 건드리지 않는다', () => {
    expect(clampGroupTitle('점심, 팟,')).toBe('점심, 팟,');
  });
});

describe('groupAddFriendsRoute', () => {
  it('상대 id 를 그대로 싣고, 비밀 1:1 만 secret=1 을 단다', () => {
    expect(groupAddFriendsRoute('bob', false)).toBe('/add-group-friends?peer=bob');
    expect(groupAddFriendsRoute('bob', true)).toBe('/add-group-friends?peer=bob&secret=1');
  });
});

describe('directGroupPeople', () => {
  function person(username: string, overrides: Partial<FriendSummary> = {}): FriendSummary {
    return {
      user_id: username,
      username,
      handle: null,
      nickname: username,
      profile_image_url: null,
      is_favorite: false,
      is_online: false,
      ...overrides,
    };
  }
  const mutual = new Set(['bob', 'carol', 'dave']);
  const people = [person('bob'), person('carol'), person('dave'), person('erin')];

  it('후보는 서로 추가한 친구에서 상대와 나를 뺀 사람이다', () => {
    const result = directGroupPeople(
      [...people, person('me')],
      new Set([...mutual, 'me']),
      'bob',
      'me',
    );

    expect(result.peer?.username).toBe('bob');
    expect(result.candidates.map((f) => f.username)).toEqual(['carol', 'dave']);
  });

  it('상대가 서로 추가한 친구가 아니면 아무도 고를 수 없다', () => {
    // erin 은 한쪽 추가 — 목록에는 있어도 단톡에 부를 수 없다.
    expect(directGroupPeople(people, mutual, 'erin', 'me')).toEqual({
      peer: null,
      candidates: [],
    });
    expect(directGroupPeople(people, mutual, 'nobody', 'me').peer).toBeNull();
    expect(directGroupPeople(people, mutual, '', 'me').peer).toBeNull();
  });

  describe('allowOneWay — 서버가 공개 계정 초대를 아는 일반 1:1 (2026-11-05)', () => {
    it('내가 추가한 공개 계정도 상대가 될 수 있고, 친구도 후보로 남는다', () => {
      const result = directGroupPeople(people, mutual, 'erin', 'me', true);

      expect(result.peer?.username).toBe('erin');
      expect(result.candidates.map((f) => f.username)).toEqual(['bob', 'carol', 'dave']);
    });

    it('후보가 넓어진다 — 친구 상대라도 한쪽 추가한 사람을 고를 수 있다. 나와 상대는 빠진다', () => {
      const result = directGroupPeople([...people, person('me')], mutual, 'bob', 'me', true);

      expect(result.candidates.map((f) => f.username)).toEqual(['carol', 'dave', 'erin']);
    });

    it('`people` 에 없는 사람(나를 추가하기만 함 · 승인 대기)은 상대가 될 수 없다', () => {
      expect(directGroupPeople(people, mutual, 'follower', 'me', true)).toEqual({
        peer: null,
        candidates: [],
      });
    });

    it('기본값은 꺼짐이다 — 넘기지 않으면 서로 추가한 친구만', () => {
      expect(directGroupPeople(people, mutual, 'erin', 'me', false).peer).toBeNull();
      expect(directGroupPeople(people, mutual, 'bob', 'me', false).candidates).toHaveLength(2);
    });
  });

  it('상대를 user_id · 핸들 · 다른 대소문자로 받아도 목록 줄의 username 으로 푼다', () => {
    const list = [person('bob', { user_id: 'uid-bob', handle: 'bob_k' }), person('carol')];

    for (const id of ['bob', 'BOB', 'uid-bob', 'Bob_K']) {
      const result = directGroupPeople(list, mutual, id, 'me');
      expect(result.peer?.username).toBe('bob');
      expect(result.candidates.map((f) => f.username)).toEqual(['carol']);
    }
  });
});
