import { fireEvent, render } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';

import { redesignColors } from '@/theme/redesign';

import type { FriendSummary } from '@/api/schemas/friends';
import {
  FriendSearchView,
  type FriendSearchViewProps,
} from '@/features/friends/components/friend-search-view';

/**
 * 친구 검색 화면 가드 — 스펙 Section A "search Icon 선택 시 친구 검색 화면으로 이동".
 *
 * 여기서 잡으려는 것: (1) 검색어를 넣기 **전**과 결과가 **0개**인 것을 같은 화면으로
 * 그리는 퇴행 — 열자마자 "찾는 사람이 없다"고 말하면 안 된다. (2) 결과 행이 친구
 * 목록과 같은 testID(`friend-{id}`)를 써서 같은 곳으로 이어지는 것.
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

function baseProps(over: Partial<FriendSearchViewProps> = {}): FriendSearchViewProps {
  return {
    query: '',
    results: [],
    onQueryChange: jest.fn(),
    onBack: jest.fn(),
    onOpenFriend: jest.fn(),
    ...over,
  };
}

/** friends-view.test.tsx 와 같은 규율 — 렌더한 화면은 그 테스트 안에서 unmount 한다. */
type Rendered = Awaited<ReturnType<typeof render>>;

async function withView(
  props: FriendSearchViewProps,
  body: (view: Rendered) => void | Promise<void>,
): Promise<void> {
  const view = await render(<FriendSearchView {...props} />);
  try {
    await body(view);
  } finally {
    await view.unmount();
  }
}

describe('<FriendSearchView /> 입력줄', () => {
  it('타이핑이 onQueryChange 로 이어진다', async () => {
    const props = baseProps();
    await withView(props, async (view) => {
      await fireEvent.changeText(view.getByTestId('friend-search-input'), '나비');
      expect(props.onQueryChange).toHaveBeenCalledWith('나비');
    });
  });

  it('채팅 검색처럼 ‹ 뒤로 버튼이 있고, 누르면 onBack 이 불린다', async () => {
    const props = baseProps();
    await withView(props, async (view) => {
      await fireEvent.press(view.getByTestId('friend-search-back'));
      expect(props.onBack).toHaveBeenCalledTimes(1);
    });
  });

  it('진입하자마자 입력칸에 포커스가 간다 (키보드 자동 노출)', async () => {
    await withView(baseProps(), (view) => {
      expect(view.getByTestId('friend-search-input').props.autoFocus).toBe(true);
    });
  });

  it('목업 문구 그대로 `Search contacts` 를 안내한다', async () => {
    await withView(baseProps(), (view) => {
      expect(view.getByPlaceholderText('Search contacts')).toBeTruthy();
    });
  });

  it('검색어가 있을 때만 지우기 버튼이 뜨고, 누르면 빈 문자열로 되돌린다', async () => {
    const empty = baseProps();
    await withView(empty, (view) => {
      expect(view.queryByTestId('friend-search-clear')).toBeNull();
    });

    const typed = baseProps({ query: '나비' });
    await withView(typed, async (view) => {
      await fireEvent.press(view.getByTestId('friend-search-clear'));
      expect(typed.onQueryChange).toHaveBeenCalledWith('');
    });
  });
});

describe('<FriendSearchView /> 네 가지 상태', () => {
  it('검색어를 넣기 전에는 "결과 없음" 이 아니라 안내를 띄운다', async () => {
    await withView(baseProps(), (view) => {
      expect(view.getByTestId('friend-search-idle')).toBeTruthy();
      expect(view.queryByTestId('friend-search-empty')).toBeNull();
    });
  });

  it('기록이 있으면 검색어가 없을 때 그 목록을 띄운다', async () => {
    const recent = [friend({ user_id: 'r1', username: 'r1', nickname: '나비야' })];
    await withView(baseProps({ recent }), (view) => {
      expect(view.getByTestId('recent-searches')).toBeTruthy();
      expect(view.getByText('Recent Searches')).toBeTruthy();
      expect(view.getByTestId('friend-r1')).toBeTruthy();
      // 기록이 있으면 안내 히어로는 자리를 내준다.
      expect(view.queryByTestId('friend-search-idle')).toBeNull();
    });
  });

  it('검색어를 넣으면 기록 대신 결과가 자리를 받는다', async () => {
    const recent = [friend({ user_id: 'r1', username: 'r1' })];
    const results = [friend({ user_id: 's1', username: 's1' })];
    await withView(baseProps({ query: '나', recent, results }), (view) => {
      expect(view.queryByTestId('recent-searches')).toBeNull();
      expect(view.getByTestId('friend-s1')).toBeTruthy();
    });
  });

  it('검색 중에는 로딩 히어로를 띄운다', async () => {
    await withView(baseProps({ query: '나비', loading: true }), (view) => {
      expect(view.getByTestId('friend-search-loading')).toBeTruthy();
      expect(view.queryByTestId('friend-search-empty')).toBeNull();
    });
  });

  it('결과가 0개면 검색용 안내를 띄운다', async () => {
    await withView(baseProps({ query: '없는사람' }), (view) => {
      expect(view.getByTestId('friend-search-empty')).toBeTruthy();
      expect(view.getByText('No Contacts Found')).toBeTruthy();
    });
  });

  it('에러면 Try Again 이 onRetry 로 이어진다', async () => {
    const onRetry = jest.fn();
    await withView(baseProps({ query: '나비', isError: true, onRetry }), async (view) => {
      expect(view.getByTestId('friend-search-error')).toBeTruthy();
      await fireEvent.press(view.getByTestId('list-retry'));
      expect(onRetry).toHaveBeenCalledTimes(1);
    });
  });

  it('결과가 있으면 로딩·에러 플래그가 켜져 있어도 목록이 이긴다', async () => {
    // 다음 검색어를 기다리는 동안 이미 보고 있던 결과가 통째로 덮이면 안 된다.
    const results = [friend({ user_id: 'u5', username: 'u5' })];
    await withView(baseProps({ query: '가', results, loading: true, isError: true }), (view) => {
      expect(view.getByTestId('friend-u5')).toBeTruthy();
      expect(view.queryByTestId('friend-search-loading')).toBeNull();
    });
  });
});

describe('<FriendSearchView /> 결과 목록', () => {
  it('결과 수를 그리고, 행을 누르면 그 친구를 연다', async () => {
    const props = baseProps({
      query: '나',
      results: [friend({ user_id: 'u7', username: 'u7', nickname: '나비야', handle: 'nabi' })],
    });
    await withView(props, async (view) => {
      expect(view.getByText('Results 1')).toBeTruthy();
      expect(view.getByText('나비야')).toBeTruthy();
      expect(view.getByText('@nabi')).toBeTruthy();

      await fireEvent.press(view.getByTestId('friend-u7'));
      expect(props.onOpenFriend).toHaveBeenCalledWith('u7');
    });
  });
});

describe('<FriendSearchView /> 최근 검색 기록', () => {
  it('Remove All 이 onClearRecent 로 이어진다', async () => {
    const onClearRecent = jest.fn();
    const recent = [friend({ user_id: 'r1', username: 'r1' })];
    await withView(baseProps({ recent, onClearRecent }), async (view) => {
      await fireEvent.press(view.getByTestId('recent-searches-clear'));
      expect(onClearRecent).toHaveBeenCalledTimes(1);
    });
  });

  it('기록 행을 누르면 그 친구를 연다 (결과 행과 같은 경로)', async () => {
    const props = baseProps({
      recent: [friend({ user_id: 'r7', username: 'r7', nickname: '나비야' })],
    });
    await withView(props, async (view) => {
      await fireEvent.press(view.getByTestId('friend-r7'));
      expect(props.onOpenFriend).toHaveBeenCalledWith('r7');
    });
  });

  it('기록이 비면 안내 히어로가 그 자리를 받는다', async () => {
    await withView(baseProps({ recent: [] }), (view) => {
      expect(view.queryByTestId('recent-searches')).toBeNull();
      expect(view.getByTestId('friend-search-idle')).toBeTruthy();
    });
  });

  it('넘겨준 순서를 그대로 그린다 (최근 것이 위)', async () => {
    const recent = [
      friend({ user_id: 'r1', username: 'r1', nickname: '최근' }),
      friend({ user_id: 'r2', username: 'r2', nickname: '예전' }),
    ];
    await withView(baseProps({ recent }), (view) => {
      // 정규식 텍스트 질의 대신 행 testID 순서로 본다 — 이름 줄은 하이라이트가 붙으면
      // 문자열이 아니라 노드가 될 수 있어서, 텍스트를 훑는 질의로 순서를 재면 취약하다.
      const ids = view
        .getAllByRole('button')
        .map((node) => node.props.testID)
        // 'friend-search-*'(뒤로·입력·지우기)는 헤더 컨트롤이다 — 행만 센다.
        .filter(
          (id: string | undefined) => id?.startsWith('friend-') && !id.startsWith('friend-search-'),
        );
      expect(ids).toEqual(['friend-r1', 'friend-r2']);
    });
  });
});

describe('<FriendSearchView /> 일치 검색어 표시', () => {
  it('이름에서 일치하는 조각만 라임으로 칠한다', async () => {
    const results = [friend({ user_id: 'm1', username: 'm1', nickname: 'ABCD' })];
    await withView(baseProps({ query: 'ABC', results }), (view) => {
      // 바깥 Text 는 'ABCD' 전체, 안쪽 Text 는 일치 조각 'ABC' 다.
      const hit = view.getByText('ABC');
      expect(StyleSheet.flatten(hit.props.style).color).toBe(redesignColors.lime);
    });
  });

  it('핸들에서도 칠하되 `@` 는 회색으로 남긴다', async () => {
    const results = [friend({ user_id: 'm2', username: 'm2', nickname: 'DEFGH', handle: 'ABC' })];
    await withView(baseProps({ query: 'ABC', results }), (view) => {
      const hit = view.getByText('ABC');
      expect(StyleSheet.flatten(hit.props.style).color).toBe(redesignColors.lime);
      // 이름은 일치가 없으므로 칠해진 조각이 이름 쪽에 생기면 안 된다.
      expect(view.getByText('DEFGH')).toBeTruthy();
    });
  });

  it('최근 검색 기록에는 칠하지 않는다 (검색어가 없는 상태다)', async () => {
    const recent = [friend({ user_id: 'r1', username: 'r1', nickname: 'ABCD' })];
    await withView(baseProps({ recent }), (view) => {
      expect(view.queryByText('ABC')).toBeNull();
      expect(view.getByText('ABCD')).toBeTruthy();
    });
  });

  it('검색어를 지우면 Recent Searches 상태로 돌아간다', async () => {
    // 스펙: "검색어 삭제 시 Recent Searches 상태로 복귀".
    const recent = [friend({ user_id: 'r1', username: 'r1' })];
    const results = [friend({ user_id: 's1', username: 's1' })];
    await withView(baseProps({ query: 'ABC', recent, results }), (view) => {
      expect(view.queryByTestId('recent-searches')).toBeNull();
    });
    await withView(baseProps({ query: '', recent, results }), (view) => {
      expect(view.getByTestId('recent-searches')).toBeTruthy();
    });
  });
});

/**
 * 한쪽 추가 (2026-10-27) — 검색 결과 · 최근 기록에도 한쪽으로 추가한 사람이 섞인다. 그 사람의 접속
 * 상태는 서버가 안 알려 주므로 친구 탭처럼 접속 배지를 안 그린다(회색 배지는 "오프라인" 으로 읽힌다).
 */
describe('<FriendSearchView /> 접속 배지는 서로 추가한 친구만', () => {
  /** 행 안의 접속 배지(아바타 모서리의 절대 위치 사각형) 수 — friends-view.test.tsx 와 같은 판정. */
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

  const people = [
    friend({ user_id: 'mutual', username: 'Mutual', nickname: '서로' }),
    friend({ user_id: 'oneway', username: 'oneway', nickname: '한쪽' }),
  ];
  const mutualUsernames = new Set(['mutual']);

  it('검색 결과 — mutualUsernames 에 없는 줄은 배지를 안 그린다', async () => {
    await withView(baseProps({ query: '서', results: people, mutualUsernames }), (view) => {
      expect(badgeCount(view.getByTestId('friend-mutual').children)).toBe(1);
      expect(badgeCount(view.getByTestId('friend-oneway').children)).toBe(0);
    });
  });

  it('최근 검색 기록도 같다', async () => {
    await withView(baseProps({ recent: people, mutualUsernames }), (view) => {
      expect(badgeCount(view.getByTestId('friend-mutual').children)).toBe(1);
      expect(badgeCount(view.getByTestId('friend-oneway').children)).toBe(0);
    });
  });

  it('mutualUsernames 를 안 넘기면 예전처럼 모든 줄에 배지', async () => {
    await withView(baseProps({ query: '서', results: people }), (view) => {
      expect(badgeCount(view.getByTestId('friend-mutual').children)).toBe(1);
      expect(badgeCount(view.getByTestId('friend-oneway').children)).toBe(1);
    });
  });
});
