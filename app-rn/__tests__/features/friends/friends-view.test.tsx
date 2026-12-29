import { fireEvent, render } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';

import type { FriendSummary } from '@/api/schemas/friends';
import { FriendsView, type FriendsViewProps } from '@/features/friends/components/friends-view';

/**
 * 친구 탭 리디자인(2026-08 목업) 가드.
 *
 * 왜 이제야 생겼나: 리스타일 직전까지 이 화면에는 **렌더 테스트가 하나도 없었다.**
 * 여덟 개 testID 를 전부 지워도 Jest 는 초록이었다(유일한 안전망은 실기기가 필요한
 * Maestro 의 `friends-add` 하나). "기능은 그대로, 디자인만" 을 검증하려면 그 계약을
 * 먼저 글로 박아야 해서 같이 쓴다.
 *
 * 여기서 잡으려는 것: (1) 껍데기를 갈아끼우다 콜백 배선이 끊기는 것 —
 * 헤더 3버튼·내 카드·친구 행·요청 수락/거절·정렬 토글. (2) 목업의 빈 화면이
 * **로딩/에러/검색무결과까지 삼켜서** "못 불러왔는데 친구를 추가하라"는 화면이
 * 되는 것. (3) Maestro 가 의존하는 `friends-add` 가 사라지는 것.
 */

function friend(over: Partial<FriendSummary> = {}): FriendSummary {
  return {
    user_id: 'u1',
    username: 'u1',
    handle: null,
    nickname: '가람',
    profile_image_url: null,
    is_favorite: false,
    is_online: false,
    ...over,
  };
}

function baseProps(over: Partial<FriendsViewProps> = {}): FriendsViewProps {
  return {
    nickname: '김비누',
    handle: 'BINU2026',
    bio: '다학제간캡스톤디자인',
    friends: [],
    requestCount: 0,
    sortMode: 'name',
    onSortModeChange: jest.fn(),
    onOpenFriend: jest.fn(),
    onOpenSearch: jest.fn(),
    onOpenAddFriend: jest.fn(),
    onOpenSettings: jest.fn(),
    onOpenRequests: jest.fn(),
    onOpenMyProfile: jest.fn(),
    ...over,
  };
}

/**
 * ⚠️ 렌더한 화면은 **그 테스트 안에서 반드시 unmount** 해야 한다. 안 하면 act()
 * 스코프가 겹쳐("overlapping act() calls") 그 뒤의 render 들이 헤더만 있는 반쪽짜리
 * 트리를 돌려주고, 실패 메시지는 "testID 를 못 찾음"으로만 나와서 컴포넌트 버그처럼
 * 읽힌다 — 처음 이 파일을 쓸 때 실제로 20개 중 17개가 그렇게 무너졌다.
 *
 * afterEach 로는 늦다: RNTL 자동 cleanup 이 먼저 동기로 unmount 하면서 이미 스코프가
 * 겹친 뒤다. 그래서 try/finally 로 감싼다 — 단언이 실패해도 unmount 는 반드시 돌아서
 * 실패 하나가 뒤따르는 테스트를 전부 무너뜨리지 않는다.
 */
type Rendered = Awaited<ReturnType<typeof render>>;

async function withView(
  props: FriendsViewProps,
  body: (view: Rendered) => void | Promise<void>,
): Promise<void> {
  const view = await render(<FriendsView {...props} />);
  try {
    await body(view);
  } finally {
    await view.unmount();
  }
}

/**
 * `node` 를 포함해 그 아래에서 `accessible === true` 인 노드 수. 스크린리더가 이 조각
 * 안에서 몇 번 멈추는지와 같은 값이다 — 행 Pressable 하나면 1 이어야 한다.
 */
function countAccessibleNodes(node: {
  props: Record<string, unknown>;
  children: unknown[];
}): number {
  const self = node.props.accessible === true ? 1 : 0;
  return node.children.reduce<number>(
    (sum, child) =>
      sum +
      (typeof child === 'object' && child !== null && 'children' in child
        ? countAccessibleNodes(child as Parameters<typeof countAccessibleNodes>[0])
        : 0),
    self,
  );
}

describe('<FriendsView /> 헤더', () => {
  it('BINU 워드마크를 그린다', async () => {
    await withView(baseProps(), async (view) => {
      expect(view.getByText('BINU')).toBeTruthy();
    });
  });

  it('검색·친구추가·설정 버튼이 각각의 콜백으로 이어진다', async () => {
    const props = baseProps();
    await withView(props, async (view) => {
      await fireEvent.press(view.getByTestId('friends-add'));
      expect(props.onOpenAddFriend).toHaveBeenCalledTimes(1);

      await fireEvent.press(view.getByTestId('friends-settings'));
      expect(props.onOpenSettings).toHaveBeenCalledTimes(1);

      // 스펙 §A — 돋보기도 화면 이동이다. 예전에는 목록 안에 입력칸을 펼치는
      // 토글이라 이 자리만 콜백이 아니었다.
      await fireEvent.press(view.getByTestId('friends-search'));
      expect(props.onOpenSearch).toHaveBeenCalledTimes(1);
    });
  });

  it('아이콘 버튼의 접근성 라벨을 유지한다 (아이콘만 있는 버튼이라 유일한 단서다)', async () => {
    // 친구가 0명이면 빈 화면 CTA 도 같이 뜬다. 그 버튼에 "친구 추가" 라벨을 또 달면
    // 음성 탐색에서 같은 이름의 버튼이 둘이 되므로, 친구가 있는 상태로 확인한다.
    await withView(baseProps({ friends: [friend()] }), (view) => {
      expect(view.getByLabelText('Search')).toBeTruthy();
      expect(view.getByLabelText('Add Friend')).toBeTruthy();
      expect(view.getByLabelText('Settings')).toBeTruthy();
    });
  });
});

describe('<FriendsView /> 내 카드', () => {
  it('이름 · @핸들 · 상태메시지 세 줄을 그린다', async () => {
    await withView(baseProps(), async (view) => {
      expect(view.getByText('김비누')).toBeTruthy();
      expect(view.getByText('@BINU2026')).toBeTruthy();
      expect(view.getByText('다학제간캡스톤디자인')).toBeTruthy();
    });
  });

  it('핸들·상태메시지가 없으면 그 줄을 아예 안 그린다 (빈 줄로 자리를 먹지 않는다)', async () => {
    await withView(baseProps({ handle: null, bio: null }), (view) => {
      expect(view.getByText('김비누')).toBeTruthy();
      expect(view.queryByText('@BINU2026')).toBeNull();
      expect(view.queryByText('다학제간캡스톤디자인')).toBeNull();
    });
  });

  it('카드를 누르면 내 프로필로 간다', async () => {
    const props = baseProps();
    await withView(props, async (view) => {
      await fireEvent.press(view.getByTestId('friends-my-card'));
      expect(props.onOpenMyProfile).toHaveBeenCalledTimes(1);
    });
  });

  it('카드 안에 접근성 정지점은 하나뿐이다 (라임 배지는 장식이라 라벨이 없다)', async () => {
    // 아바타 오른쪽 위 배지에 accessible+라벨을 달면, 안드로이드는 그걸
    // focusable 로 매핑해서 TalkBack 이 버튼 안에서 한 번 더 멈추고 뜻 없는
    // 사각형을 읽는다. 헤더 버튼 라벨 중복을 막는 것과 같은 규율.
    //
    // ⚠️ `queryAllByLabelText` 로는 이걸 **못 잡는다.** 그 쿼리는 accessibilityLabel
    // 문자열만 훑어서, 배지가 다른 라벨('온라인' 등)을 달고 정지점이 하나 더 생겨도
    // 개수가 그대로다(실제로 그 회귀를 넣어 봤을 때 이 테스트가 통과했다).
    // 그래서 라벨이 아니라 **accessible 노드 수**를 센다.
    await withView(baseProps(), (view) => {
      const card = view.getByTestId('friends-my-card');
      expect(countAccessibleNodes(card)).toBe(1);
    });
  });
});

describe('<FriendsView /> Contacts 행과 정렬 토글', () => {
  it('친구 수를 `Contacts {count}` 로 그린다 (목업 문구)', async () => {
    const friends = [friend(), friend({ user_id: 'u2', username: 'u2' })];
    await withView(baseProps({ friends }), (view) => {
      // 숫자만 라임이라 카운트 행은 <Text> 안의 중첩 span 두 조각이다.
      expect(view.getByText('2')).toBeTruthy();
      expect(view.getByText(/Contacts/)).toBeTruthy();
      expect(view.queryByText(/Friends/)).toBeNull();
    });
  });

  it('A–Z / Recent 를 누르면 그 모드로 콜백이 간다', async () => {
    const props = baseProps({ sortMode: 'name' });
    await withView(props, async (view) => {
      await fireEvent.press(view.getByTestId('friends-sort-recent'));
      expect(props.onSortModeChange).toHaveBeenCalledWith('recent');

      await fireEvent.press(view.getByTestId('friends-sort-name'));
      expect(props.onSortModeChange).toHaveBeenCalledWith('name');
    });
  });

  it('활성 축을 accessibilityState.selected 로 알린다', async () => {
    await withView(baseProps({ sortMode: 'recent' }), (view) => {
      expect(view.getByTestId('friends-sort-recent').props.accessibilityState.selected).toBe(true);
      expect(view.getByTestId('friends-sort-name').props.accessibilityState.selected).toBe(false);
    });
  });
});

describe('<FriendsView /> 빈 화면', () => {
  it('친구가 0명이면 목업의 빈 화면(픽셀 마크 + CTA)을 그린다', async () => {
    await withView(baseProps(), async (view) => {
      expect(view.getByTestId('friends-empty-hero')).toBeTruthy();
      expect(view.getByText('No Contacts Yet')).toBeTruthy();
    });
  });

  it('빈 화면의 CTA 는 헤더의 친구추가와 같은 곳으로 간다', async () => {
    const props = baseProps();
    await withView(props, async (view) => {
      await fireEvent.press(view.getByTestId('friends-empty-add'));
      expect(props.onOpenAddFriend).toHaveBeenCalledTimes(1);
    });
  });

  it('로딩 중에는 빈 화면을 띄우지 않는다 (아직 0명인지 모른다)', async () => {
    await withView(baseProps({ loading: true }), (view) => {
      expect(view.queryByTestId('friends-empty-hero')).toBeNull();
    });
  });

  it('에러일 때도 빈 화면 대신 재시도를 띄운다 ("못 불러왔는데 친구를 추가하라" 방지)', async () => {
    await withView(baseProps({ isError: true, onRetry: jest.fn() }), (view) => {
      expect(view.queryByTestId('friends-empty-hero')).toBeNull();
      expect(view.getByTestId('list-retry')).toBeTruthy();
    });
  });
});

describe('<FriendsView /> 목록', () => {
  it('친구 행을 그리고 누르면 그 친구를 연다', async () => {
    const props = baseProps({
      friends: [friend({ user_id: 'u7', username: 'u7', nickname: '나비야' })],
    });
    await withView(props, async (view) => {
      expect(view.getByText('나비야')).toBeTruthy();
      await fireEvent.press(view.getByTestId('friend-u7'));
      expect(props.onOpenFriend).toHaveBeenCalledWith('u7');
    });
  });

  it('즐겨찾기를 따로 묶어 위에 올린다', async () => {
    const friends = [
      friend({ user_id: 'a', username: 'a', nickname: '가람', is_favorite: true }),
      friend({ user_id: 'b', username: 'b', nickname: '나비' }),
    ];
    await withView(baseProps({ friends }), (view) => {
      expect(view.getByText('Favorites 1')).toBeTruthy();
      expect(view.getByTestId('friend-a')).toBeTruthy();
      expect(view.getByTestId('friend-b')).toBeTruthy();
    });
  });
});

describe('<FriendsView /> 친구 요청 아이콘 (2026-10-22)', () => {
  it('헤더 요청 아이콘이 요청 모아보기를 연다', async () => {
    const props = baseProps();
    await withView(props, async (view) => {
      await fireEvent.press(view.getByTestId('friends-requests'));
      expect(props.onOpenRequests).toHaveBeenCalledTimes(1);
    });
  });

  it('받은 요청이 있으면 라임 숫자 배지, 없으면 배지 없음', async () => {
    await withView(baseProps({ requestCount: 3 }), (view) => {
      expect(view.getByTestId('friends-requests-badge')).toBeTruthy();
      expect(view.getByText('3')).toBeTruthy();
    });
    await withView(baseProps({ requestCount: 0 }), (view) => {
      expect(view.queryByTestId('friends-requests-badge')).toBeNull();
    });
  });

  it('요청 목록은 더 이상 친구 탭 안에 없다 — 모아보기 화면으로 옮겼다', async () => {
    await withView(baseProps({ requestCount: 2 }), (view) => {
      expect(view.queryByTestId('requests-toggle')).toBeNull();
      expect(view.queryByTestId('sent-requests-toggle')).toBeNull();
    });
  });
});

describe('<FriendsView /> 행 배치 (2026-08 목업)', () => {
  it('이름과 @핸들을 한 줄에, 상태메시지를 그 아래에 그린다', async () => {
    const friends = [
      friend({
        user_id: 'u3',
        username: 'u3',
        nickname: '나비야',
        handle: 'nabi',
        bio: '오늘도 평화',
      }),
    ];
    await withView(baseProps({ friends }), (view) => {
      expect(view.getByText('나비야')).toBeTruthy();
      expect(view.getByText('@nabi')).toBeTruthy();
      expect(view.getByText('오늘도 평화')).toBeTruthy();
    });
  });

  it('이름이 아무리 길어도 핸들 자리는 안 내준다 (스펙 §D)', async () => {
    // 스펙: Username 은 "Handle 영역을 유지하는 내에서" 말줄임, Handle 은 "말줄임
    // 처리하지 않음". 둘 다 flexShrink 가 1 이면 Yoga 가 넘친 만큼을 **양쪽에** 나눠
    // 물려서 `@nabi` 도 같이 잘린다 — 그게 이 화면의 실제 버그였다.
    const long = '나'.repeat(60);
    const friends = [friend({ user_id: 'u8', username: 'u8', nickname: long, handle: 'nabi' })];
    await withView(baseProps({ friends }), (view) => {
      const name = view.getByText(long);
      const handle = view.getByText('@nabi');
      expect(name.props.numberOfLines).toBe(1);
      expect(StyleSheet.flatten(name.props.style).flexShrink).toBe(1);
      expect(StyleSheet.flatten(handle.props.style).flexShrink).toBe(0);
    });
  });

  it('내 카드와 친구 행이 같은 틀을 쓴다 (스펙 §B "Section D와 동일 구조")', async () => {
    // 예전에는 두 벌을 손으로 짜 맞춰서 이름 크기가 22 vs 21 로 이미 어긋나 있었다.
    const friends = [friend({ user_id: 'u9', username: 'u9', nickname: '나비야' })];
    await withView(baseProps({ friends }), (view) => {
      const mine = StyleSheet.flatten(view.getByText('김비누').props.style);
      const theirs = StyleSheet.flatten(view.getByText('나비야').props.style);
      expect(mine).toEqual(theirs);
    });
  });

  it('핸들·상태메시지가 없으면 그 조각을 아예 안 그린다', async () => {
    // 지금 `GET /friends` 는 bio 를 안 내려준다(스키마 주석). 그래서 이게 기본 모양이다.
    await withView(baseProps({ friends: [friend({ handle: null })] }), (view) => {
      expect(view.getByText('가람')).toBeTruthy();
      expect(view.queryByText('@u1')).toBeNull();
    });
  });

  it('친구가 전부 즐겨찾기여도 빈 화면을 띄우지 않는다', async () => {
    // 즐겨찾기는 위쪽 묶음으로 빠지므로 `others` 가 비는데, 그걸로 빈 상태를 판정하면
    // 친구를 멀쩡히 그려 놓고 바로 아래에 "친구를 추가하라"를 같이 띄운다.
    const friends = [friend({ user_id: 'f1', username: 'f1', is_favorite: true })];
    await withView(baseProps({ friends }), (view) => {
      expect(view.getByTestId('friend-f1')).toBeTruthy();
      expect(view.queryByTestId('friends-empty-hero')).toBeNull();
    });
  });
});

describe('<FriendsView /> 로딩·에러 화면 (2026-08 목업)', () => {
  it('로딩 중에는 로딩 히어로를 그린다', async () => {
    await withView(baseProps({ loading: true }), (view) => {
      expect(view.getByTestId('friends-loading-hero')).toBeTruthy();
      expect(view.getByText('Loading Contacts...')).toBeTruthy();
      expect(view.getByText('Please wait while we get things ready')).toBeTruthy();
    });
  });

  it('로딩 히어로에는 버튼이 없다 (아직 실패한 게 아니라 누를 것이 없다)', async () => {
    await withView(baseProps({ loading: true, onRetry: jest.fn() }), (view) => {
      expect(view.queryByTestId('list-retry')).toBeNull();
      expect(view.queryByTestId('friends-empty-add')).toBeNull();
    });
  });

  it('에러면 에러 히어로를 그리고 Try Again 이 onRetry 로 이어진다', async () => {
    const onRetry = jest.fn();
    await withView(baseProps({ isError: true, onRetry }), async (view) => {
      expect(view.getByTestId('friends-error-hero')).toBeTruthy();
      expect(view.getByText('Connection Error')).toBeTruthy();
      expect(view.getByText('Check your connection and try again')).toBeTruthy();

      await fireEvent.press(view.getByTestId('list-retry'));
      expect(onRetry).toHaveBeenCalledTimes(1);
    });
  });

  it('onRetry 가 없으면 버튼 없이 안내만 남는다', async () => {
    await withView(baseProps({ isError: true }), (view) => {
      expect(view.getByTestId('friends-error-hero')).toBeTruthy();
      expect(view.queryByTestId('list-retry')).toBeNull();
    });
  });

  it('데이터가 있으면 로딩·에러 플래그가 켜져 있어도 목록이 이긴다', async () => {
    // 백그라운드 refetch 실패가 이미 보고 있던 목록을 통째로 덮으면 안 된다.
    const friends = [friend({ user_id: 'u5', username: 'u5' })];
    await withView(baseProps({ friends, loading: true, isError: true }), (view) => {
      expect(view.getByTestId('friend-u5')).toBeTruthy();
      expect(view.queryByTestId('friends-loading-hero')).toBeNull();
      expect(view.queryByTestId('friends-error-hero')).toBeNull();
    });
  });
});

/**
 * 한쪽 추가 (2026-10-27) — 친구 탭 목록에는 서로 추가한 친구와 한쪽으로 추가한 사람이 같이 뜬다.
 * 한쪽으로 추가한 사람의 접속 상태는 서버가 안 알려 주므로 그 줄은 접속 배지를 안 그린다(회색
 * 배지는 "오프라인" 으로 읽힌다).
 */
describe('<FriendsView /> 서로 추가 · 한쪽 추가', () => {
  /** 행 안의 접속 배지(아바타 모서리의 절대 위치 사각형) 수. */
  function badgeCount(node: unknown): number {
    if (node === null || typeof node !== 'object') return 0;
    if (Array.isArray(node)) return node.reduce<number>((sum, n) => sum + badgeCount(n), 0);
    const n = node as { type?: string; props?: { style?: unknown }; children?: unknown[] };
    const style = StyleSheet.flatten(n.props?.style as never) as Record<string, unknown> | null;
    const self =
      n.type === 'View' && style?.position === 'absolute' && style.borderWidth !== undefined
        ? 1
        : 0;
    return self + badgeCount(n.children ?? []);
  }

  it('mutualUsernames 에 없는 줄은 접속 배지를 안 그린다', async () => {
    const friends = [
      friend({ user_id: 'mutual', username: 'mutual', nickname: '서로' }),
      friend({ user_id: 'oneway', username: 'oneway', nickname: '한쪽' }),
    ];
    await withView(baseProps({ friends, mutualUsernames: new Set(['mutual']) }), (view) => {
      expect(badgeCount(view.getByTestId('friend-mutual').children)).toBe(1);
      expect(badgeCount(view.getByTestId('friend-oneway').children)).toBe(0);
    });
  });

  it('mutualUsernames 를 안 넘기면 예전처럼 모든 줄에 배지', async () => {
    const friends = [
      friend({ user_id: 'a', username: 'a' }),
      friend({ user_id: 'b', username: 'b' }),
    ];
    await withView(baseProps({ friends }), (view) => {
      expect(badgeCount(view.getByTestId('friend-a').children)).toBe(1);
      expect(badgeCount(view.getByTestId('friend-b').children)).toBe(1);
    });
  });
});

describe('<FriendsView /> 콕 버튼 (2026-11-11)', () => {
  it('서로 추가한 친구 줄에만 콕 버튼이 붙는다', async () => {
    const friends = [
      friend({ user_id: 'm', username: 'mutual', nickname: '서로' }),
      friend({ user_id: 'o', username: 'oneway', nickname: '한쪽' }),
    ];
    await withView(baseProps({ friends, mutualUsernames: new Set(['mutual']) }), (view) => {
      expect(view.getByTestId('poke-button-mutual')).toBeTruthy();
      expect(view.queryByTestId('poke-button-oneway')).toBeNull();
    });
  });
});
