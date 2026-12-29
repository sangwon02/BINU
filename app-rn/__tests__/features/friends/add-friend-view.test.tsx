import { fireEvent, render } from '@testing-library/react-native';
import { Dimensions, StyleSheet } from 'react-native';

import {
  AddFriendConfirmModal,
  AddFriendSentModal,
} from '@/features/friends/components/add-friend-modals';
import { normalizeFriendHandleInput } from '@/features/friends/friends-model';
import type { AddFriendApproval } from '@/features/friends/use-add-friend-target';
import { useLanguageStore } from '@/features/i18n/language-store';
import {
  AddFriendView,
  type AddFriendViewProps,
} from '@/features/friends/components/add-friend-view';

/**
 * Add Contact 화면 가드 — 2026-08 목업 적용본.
 *
 * 여기서 잡으려는 것: (1) 목업의 두 상태(빈 칸 → 비활성 CTA / 채운 칸 → 활성 CTA)가
 * 실제로 갈리는가. (2) ✕ 헤더가 사라지면서 나가는 길이 `Back` 링크 하나로
 * 합쳐졌는데, `.maestro/add-friend.yaml` 이 의존하는 `add-friend-close` testID 가
 * 그 링크에 그대로 남아 있는가 — 이름을 바꾸면 e2e 가 조용히 끊긴다.
 */

function baseProps(over: Partial<AddFriendViewProps> = {}): AddFriendViewProps {
  const username = over.username ?? '';
  return {
    username,
    errorMessage: null,
    isSubmitting: false,
    sentNotice: null,
    // 확인 상태는 라우트가 들고 있다 — 테스트에서는 직접 켜고 끈다.
    confirming: false,
    onRequestConfirm: jest.fn(),
    onCancelConfirm: jest.fn(),
    // 조회 실패(= 오늘의 기본값)를 흉내낸다: 아는 것은 입력한 핸들뿐.
    target: {
      name: null,
      handle: normalizeFriendHandleInput(username),
      statusMessage: null,
      imageUri: null,
    },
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

describe('<AddFriendView /> 목업 구성', () => {
  it('라임 제목 두 줄과 안내 두 줄을 그린다', async () => {
    await withView(baseProps(), (view) => {
      // 줄바꿈은 글자로 박혀 있다 — 기기 폭에 따라 한 줄이 되면 안 된다.
      // getAllBy… 인 이유: RNTL 은 <Text> 와 그 호스트 노드를 둘 다 돌려준다.
      expect(view.getAllByText('Add\nContact').length).toBeGreaterThan(0);
      expect(
        view.getAllByText('Find people you trust\nand start secure conversations.').length,
      ).toBeGreaterThan(0);
    });
  });

  it('입력칸 라벨과 목업 문구의 플레이스홀더가 있다', async () => {
    await withView(baseProps(), (view) => {
      // 라벨은 `Contact` + 라임 별표가 한 <Text> 안에 있어서 본문이 'Contact *' 다.
      expect(view.getAllByText('Contact *').length).toBeGreaterThan(0);
      expect(view.getByPlaceholderText('Search by ID')).toBeTruthy();
    });
  });
});

describe('<AddFriendView /> CTA 활성 조건', () => {
  it('빈 칸이면 CTA 가 비활성이다 (목업 왼쪽 화면)', async () => {
    await withView(baseProps({ username: '' }), (view) => {
      expect(view.getByTestId('add-friend-submit').props.accessibilityState.disabled).toBe(true);
    });
  });

  it('공백만 넣어도 비활성이다', async () => {
    await withView(baseProps({ username: '   ' }), (view) => {
      expect(view.getByTestId('add-friend-submit').props.accessibilityState.disabled).toBe(true);
    });
  });

  it('글자가 있으면 활성이고, 눌러도 **아직 안 보낸다** — 확인 모달만 연다', async () => {
    const props = baseProps({ username: 'ABCDE' });
    await withView(props, async (view) => {
      const cta = view.getByTestId('add-friend-submit');
      expect(cta.props.accessibilityState.disabled).toBe(false);
      expect(view.queryByTestId('add-friend-confirm')).toBeNull();

      await fireEvent.press(cta);
      // 회귀 지점: 예전에는 이 버튼이 곧바로 POST 를 쐈다. 이제는 확인만 요청한다.
      expect(props.onSubmit).not.toHaveBeenCalled();
      expect(props.onRequestConfirm).toHaveBeenCalledTimes(1);
    });
  });

  it('보내는 중에는 다시 못 누른다', async () => {
    await withView(baseProps({ username: 'ABCDE', isSubmitting: true }), (view) => {
      expect(view.getByTestId('add-friend-submit').props.accessibilityState.disabled).toBe(true);
    });
  });
});

describe('<AddFriendView /> 나가는 길', () => {
  it('Back 링크가 onDismiss 로 이어진다', async () => {
    const props = baseProps();
    await withView(props, async (view) => {
      await fireEvent.press(view.getByTestId('add-friend-close'));
      expect(props.onDismiss).toHaveBeenCalledTimes(1);
    });
  });

  it('`add-friend-close` testID 는 유지된다 (.maestro/add-friend.yaml 이 쓴다)', async () => {
    await withView(baseProps(), (view) => {
      expect(view.getByText('Back')).toBeTruthy();
      expect(view.getByTestId('add-friend-close')).toBeTruthy();
    });
  });
});

describe('<AddFriendView /> 오류', () => {
  it('오류 문구를 입력칸 아래에 그린다', async () => {
    await withView(baseProps({ errorMessage: '그런 사용자가 없어요' }), (view) => {
      expect(view.getByText('그런 사용자가 없어요')).toBeTruthy();
    });
  });
});

describe('<AddFriendView /> 확인 모달 (목업 1단계)', () => {
  // 확인 상태는 이제 라우트 몫이라, 화면 테스트는 그 상태를 **켠 채로** 렌더한다.
  async function openConfirm(props: AddFriendViewProps, body: (view: Rendered) => Promise<void>) {
    await withView({ ...props, confirming: true }, body);
  }

  it('입력한 핸들을 `@` 하나만 붙여 보여준다', async () => {
    // 사람이 프로필에서 `@user_ab12cd` 를 통째로 복사해 와도 `@@` 가 되면 안 된다.
    await openConfirm(baseProps({ username: '@user_ab12cd' }), async (view) => {
      expect(view.getByTestId('add-friend-confirm-handle').props.children).toEqual([
        '@',
        'user_ab12cd',
      ]);
    });
  });

  it('조회가 되면 목업대로 이름·핸들·상태메시지가 다 찬다', async () => {
    const props = baseProps({
      username: 'user_ab12cd',
      target: {
        name: '테스트A',
        handle: 'user_ab12cd',
        statusMessage: '오늘도 평화',
        imageUri: null,
      },
    });
    await openConfirm(props, async (view) => {
      expect(view.getByTestId('add-friend-confirm-name').props.children).toBe('테스트A');
      expect(view.getByTestId('add-friend-confirm-handle').props.children).toEqual([
        '@',
        'user_ab12cd',
      ]);
      expect(view.getByTestId('add-friend-confirm-status').props.children).toBe('오늘도 평화');
    });
  });

  it('이름을 모르면 핸들 한 줄만 남는다 (오늘의 기본 모양)', async () => {
    await openConfirm(baseProps({ username: 'user_ab12cd' }), async (view) => {
      expect(view.queryByTestId('add-friend-confirm-name')).toBeNull();
      expect(view.getByTestId('add-friend-confirm-handle')).toBeTruthy();
    });
  });

  it('상태메시지가 없으면 그 줄을 아예 안 그린다', async () => {
    // 지금은 보내기 전에 상대를 조회할 길이 없어서 이게 기본 모양이다.
    // "알 수 없음" 같은 대체 문구로 자리를 채우지 않는다.
    await openConfirm(baseProps({ username: 'ABCDE' }), async (view) => {
      expect(view.getByTestId('add-friend-confirm-handle')).toBeTruthy();
      expect(view.queryByTestId('add-friend-confirm-status')).toBeNull();
    });
  });

  it('모달 안의 Add Contact 가 실제 전송이다', async () => {
    const props = baseProps({ username: 'ABCDE' });
    await openConfirm(props, async (view) => {
      await fireEvent.press(view.getByTestId('add-friend-confirm-submit'));
      expect(props.onSubmit).toHaveBeenCalledTimes(1);
    });
  });

  it('Cancel 은 아무것도 보내지 않고 모달만 닫는다', async () => {
    const props = baseProps({ username: 'ABCDE' });
    await openConfirm(props, async (view) => {
      await fireEvent.press(view.getByTestId('add-friend-confirm-cancel'));
      expect(props.onSubmit).not.toHaveBeenCalled();
      expect(props.onDismiss).not.toHaveBeenCalled();
      expect(props.onCancelConfirm).toHaveBeenCalledTimes(1);
    });
  });

  it('✕ 도 Cancel 과 같은 자리로 간다', async () => {
    const props = baseProps({ username: 'ABCDE' });
    await openConfirm(props, async (view) => {
      await fireEvent.press(view.getByTestId('add-friend-confirm-close'));
      expect(props.onSubmit).not.toHaveBeenCalled();
      expect(props.onCancelConfirm).toHaveBeenCalledTimes(1);
    });
  });

  it('보내는 중에는 확인 버튼이 잠긴다 (두 번 쏘기 방지)', async () => {
    // 모달을 먼저 연 **뒤** 전송이 시작되는 순서를 재현한다. `isSubmitting` 이 켜진
    // 채로는 아래 CTA 가 비활성이라 애초에 모달을 열 수 없다.
    const props = baseProps({ username: 'ABCDE' });
    await openConfirm(props, async (view) => {
      await view.rerender(<AddFriendView {...props} confirming isSubmitting />);
      expect(view.getByTestId('add-friend-confirm-submit').props.accessibilityState.disabled).toBe(
        true,
      );
    });
  });

  it('결과가 도착하면 확인 모달은 접히고 성공 모달만 남는다', async () => {
    const notice = {
      alreadySent: false,
      title: '친구 요청을 보냈어요',
      displayName: '테스트A',
      handleLabel: '@user_ab12cd',
      description: '상대가 수락하면 친구가 됩니다.',
    };
    await openConfirm(baseProps({ username: 'ABCDE', sentNotice: notice }), async (view) => {
      expect(view.queryByTestId('add-friend-confirm')).toBeNull();
      expect(view.getByTestId('add-friend-sent')).toBeTruthy();
    });
  });
});

describe('<AddFriendConfirmModal /> 상태메시지 줄', () => {
  it('상대가 등록해 둔 상태메시지가 있으면 핸들 아래에 그린다', async () => {
    const view = await render(
      <AddFriendConfirmModal
        visible
        handle="user_ab12cd"
        statusMessage="오늘도 평화"
        isSubmitting={false}
        onConfirm={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    try {
      expect(view.getByTestId('add-friend-confirm-status').props.children).toBe('오늘도 평화');
    } finally {
      await view.unmount();
    }
  });

  it('빈 문자열은 없는 것으로 친다 (빈 줄이 자리를 먹지 않는다)', async () => {
    const view = await render(
      <AddFriendConfirmModal
        visible
        handle="user_ab12cd"
        statusMessage=""
        isSubmitting={false}
        onConfirm={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    try {
      expect(view.queryByTestId('add-friend-confirm-status')).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});

/**
 * 2026-10-29 — 확인 창 본문이 상대에 맞게 갈린다. 공개 계정은 요청 없이 바로 추가되는데 "요청을
 * 보내" 라고 하면 결과("추가했어요")와 말이 어긋났다. 조회가 끝났는데 상대를 모르면(실패 · 옛 서버)
 * 예전 문구 그대로고, **조회 중**이면 본문을 비운 채 자리만 지킨다 — 예전 문구가 스쳤다가 바뀌면
 * 공개 계정에 틀린 말이 잠깐 보이고, 두 줄 → 한 줄로 카드가 출렁였다.
 */
describe('<AddFriendConfirmModal /> 본문 — 요청 · 바로 추가 · 조회 중 · 모름', () => {
  async function renderBody(
    needsApproval: AddFriendApproval | undefined,
  ): Promise<{ text: string; minHeight: unknown }> {
    const view = await render(
      <AddFriendConfirmModal
        visible
        handle="user_ab12cd"
        {...(needsApproval !== undefined && { needsApproval })}
        isSubmitting={false}
        onConfirm={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    try {
      const body = view.getByTestId('add-friend-confirm-body');
      return {
        text: body.props.children as string,
        minHeight: StyleSheet.flatten(body.props.style).minHeight,
      };
    } finally {
      await view.unmount();
    }
  }

  async function bodyOf(needsApproval: AddFriendApproval | undefined): Promise<string> {
    return (await renderBody(needsApproval)).text;
  }

  it('한국어 — 비공개 계정은 요청, 공개 계정은 바로 추가, 모르면 예전 문구', async () => {
    useLanguageStore.setState({ language: 'ko' });
    expect(await bodyOf(true)).toBe('요청을 보내요.\n상대가 수락하면 친구가 돼요.');
    expect(await bodyOf(false)).toBe('이 사람을 연락처에 추가해요.');
    expect(await bodyOf(null)).toBe('연락처 요청을 보내\n이 사람을 연락처에 추가해요.');
    expect(await bodyOf(undefined)).toBe('연락처 요청을 보내\n이 사람을 연락처에 추가해요.');
  });

  it('영어 화면 문구', async () => {
    expect(await bodyOf(true)).toBe('Send a request.\nYou become friends once they accept.');
    expect(await bodyOf(false)).toBe('Add this person to your contacts.');
    expect(await bodyOf(null)).toBe(
      'Send a contact request to add\nthis person to your contact list.',
    );
  });

  it('조회 중(loading)이면 어느 문구도 안 보인다 — 예전 문구도, 결과 문구도', async () => {
    expect(await bodyOf('loading')).toBe('');
    useLanguageStore.setState({ language: 'ko' });
    expect(await bodyOf('loading')).toBe('');
  });

  /** 창 크기는 그대로 두고 글자 크기 설정(fontScale)만 바꾼다. */
  function withFontScale(fontScale: number) {
    const get = Dimensions.get.bind(Dimensions);
    return jest
      .spyOn(Dimensions, 'get')
      .mockImplementation((dim) => (dim === 'window' ? { ...get('window'), fontScale } : get(dim)));
  }

  it('본문은 어느 상태든 두 줄 자리(기본 글씨 48)를 잡는다 — 조회 중 → 결과, 두 줄 → 한 줄에도 높이가 안 출렁인다', async () => {
    const spy = withFontScale(1);
    try {
      const states: (AddFriendApproval | undefined)[] = ['loading', true, false, null, undefined];
      for (const state of states) {
        expect((await renderBody(state)).minHeight).toBe(48);
      }
    } finally {
      spy.mockRestore();
    }
  });

  it('두 줄 자리는 글자 크기 설정을 따라 커진다 — 줄 간격이 글자와 함께 커져도 두 줄 높이를 지킨다', async () => {
    for (const fontScale of [1.3, 2]) {
      const spy = withFontScale(fontScale);
      try {
        expect((await renderBody('loading')).minHeight).toBe(24 * 2 * fontScale);
        expect((await renderBody(false)).minHeight).toBe(24 * 2 * fontScale);
      } finally {
        spy.mockRestore();
      }
    }
  });

  it('Add Contact 화면은 조회한 상대의 needsApproval 을 확인 창에 넘긴다', async () => {
    const props = baseProps({ username: 'hana', confirming: true });
    await withView(
      { ...props, target: { ...props.target, name: null, needsApproval: 'loading' } },
      (view) => {
        expect(view.getByTestId('add-friend-confirm-body').props.children).toBe('');
      },
    );
    await withView(
      { ...props, target: { ...props.target, name: 'Hana', needsApproval: false } },
      (view) => {
        expect(view.getByTestId('add-friend-confirm-body').props.children).toBe(
          'Add this person to your contacts.',
        );
      },
    );
    await withView(
      { ...props, target: { ...props.target, name: 'Hana', needsApproval: true } },
      (view) => {
        expect(view.getByTestId('add-friend-confirm-body').props.children).toBe(
          'Send a request.\nYou become friends once they accept.',
        );
      },
    );
  });
});

describe('모달 버튼·제목 회귀', () => {
  /**
   * ⚠️ 실기기에서 성공 모달의 `Done` 이 **보이지 않던** 회귀.
   *
   * 원인: 두 버튼이 나란한 행에서 쓰려고 `flex: 1` 을 공용 버튼 스타일에 넣어 뒀는데,
   * `Done` 은 세로 컨테이너(모달 카드)의 직계 자식이라 flex 주축이 세로가 된다.
   * `flex: 1` 이 함께 거는 `flexBasis: 0` 이 `height: 52` 를 덮고, 카드에는 늘어날
   * 여유 공간이 없어서 높이 0 으로 접혔다.
   */
  it('Done 버튼은 세로 주축에서 접히지 않는다 (flex 를 물려받지 않는다)', async () => {
    const view = await render(
      <AddFriendSentModal visible alreadySent={false} onDone={jest.fn()} />,
    );
    try {
      const style = StyleSheet.flatten(view.getByTestId('add-friend-done').props.style);
      expect(style.height).toBe(52);
      // 이 줄이 이 테스트의 전부다 — flex 가 붙는 순간 높이가 0 이 된다.
      expect(style.flex).toBeUndefined();
      expect(style.flexBasis).toBeUndefined();
    } finally {
      await view.unmount();
    }
  });

  it('확인 모달의 두 버튼은 행을 반씩 나눠 가진다 (여기서는 flex 가 필요하다)', async () => {
    const view = await render(
      <AddFriendConfirmModal
        visible
        handle="user_ab12cd"
        isSubmitting={false}
        onConfirm={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    try {
      for (const id of ['add-friend-confirm-cancel', 'add-friend-confirm-submit']) {
        const style = StyleSheet.flatten(view.getByTestId(id).props.style);
        expect(style.flex).toBe(1);
        expect(style.height).toBe(52);
      }
    } finally {
      await view.unmount();
    }
  });

  it('추가 결과에 맞는 제목 · 본문 — 공개 계정은 요청이 아니라 바로 추가 (2026-10-27)', async () => {
    const added = await render(
      <AddFriendSentModal visible alreadySent={false} followState="following" onDone={jest.fn()} />,
    );
    try {
      expect(added.getByText('Contact Added')).toBeTruthy();
      expect(added.getByText('You can message them now.')).toBeTruthy();
      expect(added.queryByText('Contact Request Sent')).toBeNull();
    } finally {
      await added.unmount();
    }

    const mutual = await render(
      <AddFriendSentModal visible alreadySent={false} followState="friend" onDone={jest.fn()} />,
    );
    try {
      expect(mutual.getByText("You're now friends.")).toBeTruthy();
    } finally {
      await mutual.unmount();
    }

    // 이미 친구를 @아이디로 다시 추가 — 서버가 `already` + `friend` 를 준다. 새 친구 소식이 아니다.
    const alreadyFriends = await render(
      <AddFriendSentModal visible alreadySent followState="friend" onDone={jest.fn()} />,
    );
    try {
      expect(alreadyFriends.getByText('Already Friends')).toBeTruthy();
      expect(alreadyFriends.getByText("You're already friends.")).toBeTruthy();
      expect(alreadyFriends.queryByText('Contact Added')).toBeNull();
      expect(alreadyFriends.queryByText("You're now friends.")).toBeNull();
    } finally {
      await alreadyFriends.unmount();
    }

    // 비공개 계정(승인 대기)과 옛 서버(결과 없음)는 예전 그대로.
    const pending = await render(
      <AddFriendSentModal visible alreadySent={false} followState="pending" onDone={jest.fn()} />,
    );
    try {
      expect(pending.getByText('Contact Request Sent')).toBeTruthy();
    } finally {
      await pending.unmount();
    }
  });

  it('제목은 어느 기기에서도 한 줄이다', async () => {
    // "Contact Request Sent" 는 Michroma 21pt 에서 312pt — 좁은 기기의 카드 안폭
    // (375 − 40 − 40 = 295pt)을 넘겨서, 고정하지 않으면 두 줄로 접힌다.
    const view = await render(
      <AddFriendSentModal visible alreadySent={false} onDone={jest.fn()} />,
    );
    try {
      const title = view.getByText('Contact Request Sent');
      expect(title.props.numberOfLines).toBe(1);
      // 잘라 내는 대신 줄여서 맞춘다 — `Contact Request Se…` 는 뜻이 안 읽힌다.
      expect(title.props.adjustsFontSizeToFit).toBe(true);
    } finally {
      await view.unmount();
    }
  });
});
