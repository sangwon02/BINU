/**
 * 친구 추가 화면의 아이디 검색 구역 — 치는 동안 입력칸 아래에 맞는 사람이 뜬다.
 *
 * 지키는 것: 상태마다 다른 안내(안내 · 로딩 · 없음 · 오류 · 속도 제한 · 잘림), 관계 칩 문구,
 * 접속 배지는 친구만, 하이라이트는 정규화한 검색어로, 줄을 누르면 키보드를 내리고 프로필로,
 * 글자를 치면 큰 제목을 접되 입력칸 · CTA · Back 의 testID 는 그대로, 옛 서버(unsupported)나
 * 검색 상태를 안 넘긴 화면은 이 기능 이전 모양 그대로.
 *
 * ⚠️ 이 저장소의 RNTL 은 render/act 가 비동기다(await 필수).
 */
import { act, fireEvent, render } from '@testing-library/react-native';
import { router } from 'expo-router';
import { Dimensions, Keyboard, StyleSheet, Text } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import AddFriendRoute from '@/app/(app)/add-friend';
import { redesignColors } from '@/theme/redesign';
import {
  AddFriendView,
  type AddFriendViewProps,
} from '@/features/friends/components/add-friend-view';
import {
  BADGE_OFFLINE,
  HANDLE_MIN_WIDTH,
  PersonRow,
} from '@/features/friends/components/friend-row';
import type { UserSearch, UserSearchRow } from '@/features/friends/use-user-search';
import { useLanguageStore } from '@/features/i18n/language-store';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() },
}));

// 라우트 테스트용 — 화면 컴포넌트는 이 모듈들을 값으로 쓰지 않는다.
const mockSearch: { current: UserSearch | null } = { current: null };
jest.mock('@/features/friends/use-user-search', () => ({
  useUserSearch: () => mockSearch.current,
}));
// 마지막 호출의 인자 — 라우트가 검색 결과를 넘기는지 본다.
const mockTargetArgs: { current: unknown[] } = { current: [] };
jest.mock('@/features/friends/use-add-friend-target', () => ({
  useAddFriendTarget: (...args: unknown[]) => {
    mockTargetArgs.current = args;
    return {
      profile: null,
      isLoading: false,
      preview: { name: null, handle: args[0], statusMessage: null, imageUri: null },
    };
  },
}));
jest.mock('@/api/hooks/useFriends', () => ({
  useCreateFriendRequest: () => ({
    mutate: jest.fn(),
    reset: jest.fn(),
    isPending: false,
    isError: false,
  }),
}));

function row(over: Partial<UserSearchRow> = {}): UserSearchRow {
  return {
    user_id: 'u_kim',
    username: 'u_kim',
    handle: 'kim',
    nickname: '김비누',
    profile_image_url: null,
    relation: 'none',
    is_online: false,
    ...over,
  };
}

function search(over: Partial<UserSearch> = {}): UserSearch {
  return {
    query: 'kim',
    results: [],
    unsupported: false,
    loading: false,
    isError: false,
    rateLimited: false,
    truncated: false,
    retry: jest.fn(),
    ...over,
  };
}

function baseProps(over: Partial<AddFriendViewProps> = {}): AddFriendViewProps {
  return {
    username: '',
    errorMessage: null,
    isSubmitting: false,
    sentNotice: null,
    confirming: false,
    onRequestConfirm: jest.fn(),
    onCancelConfirm: jest.fn(),
    target: { name: null, handle: '', statusMessage: null, imageUri: null },
    onUsernameChange: jest.fn(),
    onSubmit: jest.fn(),
    onDismiss: jest.fn(),
    ...over,
  };
}

type Rendered = Awaited<ReturnType<typeof render>>;

async function withView(
  props: AddFriendViewProps,
  body: (view: Rendered) => void | Promise<void>,
): Promise<void> {
  const view = await render(<AddFriendView {...props} />);
  try {
    await body(view);
  } finally {
    await view.unmount();
  }
}

/** 렌더 트리에서 접속 배지(아바타 모서리의 absolute 사각형)를 모은다. */
interface JsonNode {
  type: string;
  props: { style?: unknown };
  children: (JsonNode | string)[] | null;
}
function badges(tree: unknown): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  const walk = (node: unknown) => {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    const n = node as JsonNode;
    const style = StyleSheet.flatten(n.props?.style as never) as Record<string, unknown> | null;
    if (n.type === 'View' && style?.position === 'absolute' && style.borderWidth !== undefined) {
      found.push(style);
    }
    (n.children ?? []).forEach(walk);
  };
  walk(tree);
  return found;
}

describe('검색 구역이 없을 때 — 이 기능 이전 그대로', () => {
  it('userSearch 를 안 넘기면 결과 구역 · 안내가 없고 큰 제목이 그대로다', async () => {
    await withView(baseProps({ username: 'kim' }), (view) => {
      expect(view.getAllByText('Add\nContact').length).toBeGreaterThan(0);
      expect(view.queryByTestId('add-friend-title-compact')).toBeNull();
      expect(view.queryByTestId('user-search-idle')).toBeNull();
      expect(view.queryByTestId('user-search-results')).toBeNull();
    });
  });

  it('옛 서버(unsupported)면 글자를 쳐도 목록 · 접힌 제목 없이 CTA 경로만 남는다', async () => {
    await withView(
      baseProps({
        username: 'kim',
        userSearch: search({ unsupported: true, results: [row()] }),
      }),
      (view) => {
        expect(view.getAllByText('Add\nContact').length).toBeGreaterThan(0);
        expect(view.queryByTestId('user-search-u_kim')).toBeNull();
        expect(view.queryByTestId('user-search-loading')).toBeNull();
        expect(view.getByTestId('add-friend-submit').props.accessibilityState.disabled).toBe(false);
      },
    );
  });
});

describe('검색 구역 · 상태', () => {
  it('아직 안 쳤으면 안내 한 줄과 큰 제목', async () => {
    await withView(baseProps({ userSearch: search({ query: '' }) }), (view) => {
      expect(view.getByTestId('user-search-idle')).toBeTruthy();
      expect(view.getByText('Type an @ID or name to see matching people.')).toBeTruthy();
      expect(view.getAllByText('Add\nContact').length).toBeGreaterThan(0);
    });
  });

  it('글자를 치면 큰 제목 · 안내를 한 줄로 접고, 입력칸 · CTA · Back testID 는 그대로다', async () => {
    await withView(
      baseProps({ username: 'ki', userSearch: search({ query: 'ki', loading: true }) }),
      (view) => {
        expect(view.getByTestId('add-friend-title-compact')).toBeTruthy();
        // 기본 normalizer 는 줄바꿈을 공백으로 접어 한 줄 제목 · CTA 와 섞이므로 원문 그대로 찾는다.
        expect(view.queryByText('Add\nContact', { normalizer: (text) => text })).toBeNull();
        expect(
          view.queryByText('Find people you trust\nand start secure conversations.'),
        ).toBeNull();
        expect(view.getByTestId('add-friend-username').props.value).toBe('ki');
        expect(view.getByTestId('add-friend-submit')).toBeTruthy();
        expect(view.getByTestId('add-friend-close')).toBeTruthy();
      },
    );
  });

  it('묻는 중이면 로딩', async () => {
    await withView(
      baseProps({ username: 'kim', userSearch: search({ loading: true }) }),
      (view) => {
        expect(view.getByTestId('user-search-loading')).toBeTruthy();
      },
    );
  });

  it('맞는 사람이 없으면 빈 결과 안내', async () => {
    await withView(baseProps({ username: 'kim', userSearch: search() }), (view) => {
      expect(view.getByTestId('user-search-empty')).toBeTruthy();
      expect(view.getByText('No one matches that ID or name.')).toBeTruthy();
    });
  });

  it('실패하면 오류 안내와 Try Again — 누르면 다시 묻는다', async () => {
    const state = search({ isError: true });
    await withView(baseProps({ username: 'kim', userSearch: state }), async (view) => {
      expect(view.getByTestId('user-search-error')).toBeTruthy();
      await fireEvent.press(view.getByText('Try Again'));
      expect(state.retry).toHaveBeenCalledTimes(1);
    });
  });

  it('속도 제한(429)은 오류와 다른 문구이고, 창 안에서 눌러 봐야 또 막히는 Try Again 은 없다', async () => {
    const state = search({ rateLimited: true });
    await withView(baseProps({ username: 'kim', userSearch: state }), (view) => {
      expect(view.getByTestId('user-search-rate-limited')).toBeTruthy();
      expect(view.queryByTestId('user-search-error')).toBeNull();
      expect(
        view.getByText("You searched too quickly.\nWe'll search again in a moment."),
      ).toBeTruthy();
      // 다시 묻는 건 훅의 타이머 몫이다(창이 지나면 저절로).
      expect(view.queryByTestId('user-search-retry')).toBeNull();
      expect(view.queryByText('Try Again')).toBeNull();
    });
  });

  it('속도 제한 문구 한국어', async () => {
    useLanguageStore.setState({ language: 'ko' });
    await withView(
      baseProps({ username: 'kim', userSearch: search({ rateLimited: true }) }),
      (view) => {
        expect(
          view.getByText('검색을 너무 빠르게 했어요.\n잠시 후 다시 찾아 볼게요.'),
        ).toBeTruthy();
        expect(view.queryByText('다시 시도')).toBeNull();
      },
    );
  });

  it('잘린 결과면 더 입력하라는 안내', async () => {
    await withView(
      baseProps({ username: 'kim', userSearch: search({ results: [row()], truncated: true }) }),
      (view) => {
        expect(view.getByTestId('user-search-truncated')).toBeTruthy();
      },
    );
    await withView(
      baseProps({ username: 'kim', userSearch: search({ results: [row()] }) }),
      (view) => {
        expect(view.queryByTestId('user-search-truncated')).toBeNull();
      },
    );
  });

  it('직전 결과가 있으면 로딩 중에도 목록을 그대로 둔다 (깜빡이지 않게)', async () => {
    await withView(
      baseProps({
        username: 'kimc',
        userSearch: search({ query: 'kimc', loading: true, results: [row()] }),
      }),
      (view) => {
        expect(view.getByTestId('user-search-u_kim')).toBeTruthy();
        expect(view.queryByTestId('user-search-loading')).toBeNull();
      },
    );
  });
});

describe('검색 결과 줄', () => {
  const results = [
    row({ user_id: 'u_f', username: 'u_f', handle: 'kim_f', relation: 'friend', is_online: true }),
    row({ user_id: 'u_i', username: 'u_i', handle: 'kim_i', relation: 'incoming' }),
    row({ user_id: 'u_r', username: 'u_r', handle: 'kim_r', relation: 'requested' }),
    row({ user_id: 'u_n', username: 'u_n', handle: 'kim_n', relation: 'none' }),
  ];

  // 한쪽 추가 · 차단 (2026-10-27) — 추가됨 · 나를 추가함 · 차단됨. "요청 보냄" 은 "요청됨" 이 됐다
  // (프로필 버튼과 같은 말).
  const oneWay = [
    row({ user_id: 'u_g', username: 'u_g', handle: 'kim_g', relation: 'following' }),
    row({ user_id: 'u_o', username: 'u_o', handle: 'kim_o', relation: 'follower' }),
    row({ user_id: 'u_b', username: 'u_b', handle: 'kim_b', relation: 'blocked' }),
  ];

  it('관계 칩 — 친구 · 요청 받음 · 요청됨, 관계가 없으면 칩도 없다', async () => {
    await withView(baseProps({ username: 'kim', userSearch: search({ results }) }), (view) => {
      expect(view.getByTestId('user-search-relation-u_f')).toHaveTextContent('Friend');
      expect(view.getByTestId('user-search-relation-u_i')).toHaveTextContent('Request Received');
      expect(view.getByTestId('user-search-relation-u_r')).toHaveTextContent('Requested');
      expect(view.queryByTestId('user-search-relation-u_n')).toBeNull();
    });
  });

  it('관계 칩 한국어 — 프로필 화면 버튼과 같은 말', async () => {
    useLanguageStore.setState({ language: 'ko' });
    await withView(baseProps({ username: 'kim', userSearch: search({ results }) }), (view) => {
      expect(view.getByTestId('user-search-relation-u_f')).toHaveTextContent('친구');
      expect(view.getByTestId('user-search-relation-u_i')).toHaveTextContent('요청 받음');
      expect(view.getByTestId('user-search-relation-u_r')).toHaveTextContent('요청됨');
    });
  });

  it('한쪽 추가 · 차단 칩 — 추가됨 · 나를 추가함 · 차단됨', async () => {
    useLanguageStore.setState({ language: 'ko' });
    await withView(
      baseProps({ username: 'kim', userSearch: search({ results: oneWay }) }),
      (view) => {
        expect(view.getByTestId('user-search-relation-u_g')).toHaveTextContent('추가됨');
        expect(view.getByTestId('user-search-relation-u_o')).toHaveTextContent('나를 추가함');
        expect(view.getByTestId('user-search-relation-u_b')).toHaveTextContent('차단됨');
      },
    );
  });

  it('받은 요청 · 나를 추가함 칩만 라임이다 — 내가 할 일이 남은 줄', async () => {
    await withView(
      baseProps({ username: 'kim', userSearch: search({ results: [...results, ...oneWay] }) }),
      (view) => {
        const color = (label: string) =>
          StyleSheet.flatten(view.getByText(label).props.style).color;
        expect(color('Request Received')).toBe(redesignColors.onDarkAccent);
        expect(color('Added You')).toBe(redesignColors.onDarkAccent);
        expect(color('Friend')).toBe(redesignColors.onDarkSecondary);
        expect(color('Requested')).toBe(redesignColors.onDarkSecondary);
        expect(color('Added')).toBe(redesignColors.onDarkSecondary);
        expect(color('Blocked')).toBe(redesignColors.onDarkSecondary);
      },
    );
  });

  it('접속 배지는 친구 줄에만 있다', async () => {
    await withView(
      baseProps({ username: 'kim', userSearch: search({ results: [results[0]!, results[3]!] }) }),
      (view) => {
        const found = badges(view.toJSON());
        expect(found).toHaveLength(1);
        expect(found[0]?.backgroundColor).toBe(redesignColors.lime);
      },
    );
  });

  it('하이라이트는 사람이 친 `@Kim` 이 아니라 정규화한 검색어로 칠한다', async () => {
    await withView(
      baseProps({
        username: '@Kim',
        userSearch: search({
          query: 'kim',
          results: [row({ nickname: 'Kimberly', handle: 'x1' })],
        }),
      }),
      (view) => {
        const lime = view
          .getAllByText('Kim')
          .filter((node) => StyleSheet.flatten(node.props.style)?.color === redesignColors.lime);
        expect(lime.length).toBeGreaterThan(0);
      },
    );
  });

  it('줄을 누르면 키보드를 내리고 그 사람의 user_id 로 연다', async () => {
    const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => undefined);
    const onOpenUser = jest.fn();
    try {
      await withView(
        baseProps({ username: 'kim', userSearch: search({ results }), onOpenUser }),
        async (view) => {
          await fireEvent.press(view.getByTestId('user-search-u_n'));
          expect(dismiss).toHaveBeenCalledTimes(1);
          expect(onOpenUser).toHaveBeenCalledWith('u_n');
          // 줄을 눌러도 요청이 나가지 않는다 — 추가 · 수락은 프로필 화면의 버튼이 한다.
          expect(view.queryByTestId('add-friend-confirm')).toBeNull();
        },
      );
    } finally {
      dismiss.mockRestore();
    }
  });
});

describe('<PersonRow /> 새 선택 칸의 기본값', () => {
  it('showPresence · trailing 을 안 넘기면 배지가 그대로 있고 뒤에 붙는 것이 없다', async () => {
    const view = await render(
      <PersonRow testID="p" name="가람" handle="garam" online={false} onPress={jest.fn()} />,
    );
    try {
      const found = badges(view.toJSON());
      expect(found).toHaveLength(1);
      expect(found[0]?.backgroundColor).toBe(BADGE_OFFLINE);
      // 핸들은 스펙 D 그대로 — 안 줄고 말줄임도 없다.
      const handle = view.getByText('@garam');
      expect(StyleSheet.flatten(handle.props.style)).toMatchObject({ flexShrink: 0 });
      expect(StyleSheet.flatten(handle.props.style).minWidth).toBeUndefined();
      expect(handle.props.ellipsizeMode).toBeUndefined();
    } finally {
      await view.unmount();
    }
  });

  it('trailing 이 있으면 핸들도 이름과 같이 줄고(최소 폭 · 끝 말줄임) 칩 밑으로 넘치지 않는다', async () => {
    const view = await render(
      <PersonRow
        testID="p"
        name="가람"
        handle="a_really_long_handle_for_chip"
        online={false}
        trailing={<Text>칩</Text>}
        onPress={jest.fn()}
      />,
    );
    try {
      const handle = view.getByText('@a_really_long_handle_for_chip');
      expect(StyleSheet.flatten(handle.props.style)).toMatchObject({
        flexShrink: 1,
        minWidth: HANDLE_MIN_WIDTH,
      });
      expect(handle.props.ellipsizeMode).toBe('tail');
    } finally {
      await view.unmount();
    }
  });

  it('showPresence={false} 면 배지가 없고, trailing 은 줄 끝에 그린다', async () => {
    const view = await render(
      <PersonRow
        testID="p"
        name="가람"
        online={false}
        showPresence={false}
        trailing={<Text>칩</Text>}
        onPress={jest.fn()}
      />,
    );
    try {
      expect(badges(view.toJSON())).toHaveLength(0);
      expect(view.getByTestId('p')).toHaveTextContent(/칩/);
    } finally {
      await view.unmount();
    }
  });
});

describe('자판이 올라온 동안', () => {
  /** 등록된 키보드 리스너를 잡아 두고 직접 발화시킨다(use-composer-bottom-inset 테스트와 같은 방식). */
  function captureKeyboardListeners() {
    const handlers: Record<string, (event: unknown) => void> = {};
    const spy = jest.spyOn(Keyboard, 'addListener').mockImplementation(((
      event: string,
      cb: (event: unknown) => void,
    ) => {
      handlers[event] = cb;
      return { remove: jest.fn() };
    }) as unknown as typeof Keyboard.addListener);
    return { handlers, spy };
  }

  async function renderWithInsets(props: AddFriendViewProps) {
    return render(
      <SafeAreaInsetsContext.Provider value={{ top: 62, right: 0, bottom: 34, left: 0 }}>
        <AddFriendView {...props} />
      </SafeAreaInsetsContext.Provider>,
    );
  }

  it('자판이 CTA 를 넘어 가린 만큼 본문 끝에 빈칸을 더해 마지막 결과 줄까지 올릴 수 있다', async () => {
    const { handlers, spy } = captureKeyboardListeners();
    const view = await renderWithInsets(
      baseProps({ username: 'kim', userSearch: search({ results: [row()], truncated: true }) }),
    );
    try {
      await fireEvent(view.getByTestId('add-friend-footer'), 'layout', {
        nativeEvent: { layout: { x: 0, y: 0, width: 393, height: 138 } },
      });
      expect(view.queryByTestId('add-friend-keyboard-spacer')).toBeNull();

      const keyboardHeight = 336;
      await act(async () =>
        (handlers.keyboardWillShow ?? handlers.keyboardDidShow)?.({
          endCoordinates: {
            screenY: Dimensions.get('screen').height - keyboardHeight,
            height: keyboardHeight,
          },
        }),
      );
      // 자판 336 − 하단 안전영역 34 − CTA 묶음 138 = 164 만큼 스크롤 영역이 자판 밑에 깔렸다.
      const spacer = view.getByTestId('add-friend-keyboard-spacer');
      expect(StyleSheet.flatten(spacer.props.style).height).toBe(keyboardHeight - 34 - 138);

      await act(async () => (handlers.keyboardWillHide ?? handlers.keyboardDidHide)?.(undefined));
      expect(view.queryByTestId('add-friend-keyboard-spacer')).toBeNull();
    } finally {
      await view.unmount();
      spy.mockRestore();
    }
  });

  it('결과를 끌면 자판이 내려가고, 검색 구역이 없는 옛 화면은 빈칸 · 끌어내리기 모두 그대로다', async () => {
    const { handlers, spy } = captureKeyboardListeners();
    try {
      await withView(baseProps({ username: 'kim', userSearch: search() }), (view) => {
        expect(view.getByTestId('add-friend-scroll').props.keyboardDismissMode).toBe('on-drag');
      });

      const legacy = await renderWithInsets(baseProps({ username: 'kim' }));
      try {
        expect(legacy.getByTestId('add-friend-scroll').props.keyboardDismissMode).toBeUndefined();
        await act(async () =>
          (handlers.keyboardWillShow ?? handlers.keyboardDidShow)?.({
            endCoordinates: { screenY: Dimensions.get('screen').height - 336, height: 336 },
          }),
        );
        expect(legacy.queryByTestId('add-friend-keyboard-spacer')).toBeNull();
      } finally {
        await legacy.unmount();
      }
    } finally {
      spy.mockRestore();
    }
  });
});

describe('/add-friend 라우트', () => {
  beforeEach(() => {
    jest.mocked(router.push).mockClear();
  });

  it('검색 결과 줄을 누르면 친구 프로필 화면으로 간다', async () => {
    mockSearch.current = search({ query: '', results: [] });
    const view = await render(<AddFriendRoute />);
    try {
      await fireEvent.changeText(view.getByTestId('add-friend-username'), 'kim');
      mockSearch.current = search({ results: [row()] });
      await fireEvent.changeText(view.getByTestId('add-friend-username'), 'kim ');
      await fireEvent.press(view.getByTestId('user-search-u_kim'));
      expect(router.push).toHaveBeenCalledWith('/friend/u_kim');
    } finally {
      await view.unmount();
    }
  });

  /**
   * 2026-10-29 — 확인 창 본문(요청 · 바로 추가)을 조회를 기다리지 않고 정하려면, 상대 조회 훅이
   * 이미 받은 검색 결과를 알아야 한다. 확인 창이 열릴 때만 조회가 켜지는 것은 그대로다.
   */
  it('상대 조회 훅에 지금 검색 결과를 넘기고, 조회는 확인 창이 열릴 때만 켠다', async () => {
    const results = [row({ is_private: true })];
    mockSearch.current = search({ results });
    const view = await render(<AddFriendRoute />);
    try {
      await fireEvent.changeText(view.getByTestId('add-friend-username'), 'kim');
      expect(mockTargetArgs.current).toEqual(['kim', false, results]);
      expect(mockTargetArgs.current[2]).toBe(results);
      await fireEvent.press(view.getByTestId('add-friend-submit'));
      expect(mockTargetArgs.current).toEqual(['kim', true, results]);
    } finally {
      await view.unmount();
    }
  });
});
