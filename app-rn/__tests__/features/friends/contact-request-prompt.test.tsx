import { act, fireEvent, render } from '@testing-library/react-native';
import { createMMKV } from 'react-native-mmkv';

import type { FriendRequest } from '@/api/schemas/friends';
import { useToastStore } from '@/components/toast';
import { ContactRequestPrompt } from '@/features/friends/components/contact-request-prompt';
import { useNewFollowerSeenStore } from '@/features/friends/new-follower-seen';
import { useLanguageStore } from '@/features/i18n/language-store';
import { requestRowKey } from '@/features/friends/request-row-marks';
import { useAuthStore } from '@/store/auth-store';

/**
 * 받은 친구 요청 모달(2026-10-22 목업) — 요청이 있으면 뜨고, × 는 이번 실행 동안만 건너뛰고,
 * 수락·거절은 토스트를 띄우고, 여러 개면 순서대로 뜬다.
 */

let mockRequests: FriendRequest[] = [];
const mockAccept = jest.fn();
const mockReject = jest.fn();

jest.mock('@/api/hooks/useFriends', () => ({
  useFriendRequests: () => ({ data: mockRequests }),
  useAcceptFriendRequest: () => ({ mutate: mockAccept, isPending: false }),
  useRejectFriendRequest: () => ({ mutate: mockReject, isPending: false }),
}));

let mockPathname = '/chats';
jest.mock('expo-router', () => ({ usePathname: () => mockPathname }));

/** 서버 시각 — 줄(Follow 행)이 만들어진 때. 같은 사람이 다시 보내면 같은 id 의 새 줄이다. */
const T_OLD = '2026-10-01T00:00:00.000000+00:00';
const T_NEW = '2026-10-27T12:00:00.000000+00:00';

function request(username: string, nickname: string, bio?: string): FriendRequest {
  return {
    request_id: `follow-${username}-me`,
    from_user_id: username,
    username,
    handle: `${username}_h`,
    nickname,
    status: 'pending',
    created_at: T_OLD,
    follow_state: 'pending',
    ...(bio !== undefined && { bio }),
  };
}

/** 같은 사람이 나중에 다시 보낸 요청 — id 는 같고 줄은 새것이다. */
function again(previous: FriendRequest, createdAt: string = T_NEW): FriendRequest {
  return { ...previous, created_at: createdAt };
}

// 테스트마다 다른 계정 — "이미 띄운 요청" 기록(MMKV, 계정별)이 테스트 사이에 새지 않게.
let account = 0;

beforeEach(() => {
  account += 1;
  useAuthStore.setState({ username: `me${account}` });
  mockPathname = '/chats';
  mockRequests = [];
  mockAccept.mockReset();
  mockReject.mockReset();
  useToastStore.setState({ current: null });
});

it('요청이 없으면 모달이 없다', async () => {
  const view = await render(<ContactRequestPrompt />);
  try {
    expect(view.queryByTestId('contact-request')).toBeNull();
  } finally {
    await view.unmount();
  }
});

it('요청자 이름 · 핸들 · 상태메시지를 카드에 그린다', async () => {
  mockRequests = [request('kim', '김비누', '다학제간캡스톤디자인')];
  const view = await render(<ContactRequestPrompt />);
  try {
    expect(view.getByTestId('contact-request-name').props.children).toBe('김비누');
    expect(view.getByTestId('contact-request-handle').props.children).toEqual(['@', 'kim_h']);
    expect(view.getByTestId('contact-request-status').props.children).toBe('다학제간캡스톤디자인');
    expect(
      view.getByText('김비누 wants to add you as a contact and start a secure conversation.'),
    ).toBeTruthy();
  } finally {
    await view.unmount();
  }
});

/**
 * 2026-10-29 — 본문 · 버튼은 언어 설정을 따른다. 제목 `Contact Request` 는 Michroma(한글 글리프
 * 없음)라 한국어 화면에서도 영어 그대로다.
 */
it('한국어 화면 — 본문 · 버튼은 한국어, 제목은 영어 그대로', async () => {
  useLanguageStore.setState({ language: 'ko' });
  mockRequests = [request('kim', '김비누')];
  const view = await render(<ContactRequestPrompt />);
  try {
    expect(view.getByTestId('contact-request-body').props.children).toBe(
      '김비누님이 친구 추가를 요청했어요.\n수락하면 안전한 대화를 시작할 수 있어요.',
    );
    expect(view.getByText('거절')).toBeTruthy();
    expect(view.getByText('수락')).toBeTruthy();
    expect(view.queryByText('Decline')).toBeNull();
    expect(view.queryByText('Accept')).toBeNull();
    expect(view.getByText('Contact Request')).toBeTruthy();
  } finally {
    await view.unmount();
  }
});

it('영어 화면 — 버튼은 Decline / Accept 그대로', async () => {
  mockRequests = [request('kim', '김비누')];
  const view = await render(<ContactRequestPrompt />);
  try {
    expect(view.getByText('Decline')).toBeTruthy();
    expect(view.getByText('Accept')).toBeTruthy();
    expect(view.getByText('Contact Request')).toBeTruthy();
  } finally {
    await view.unmount();
  }
});

it('Accept 는 수락하고 성공 토스트, 그다음 요청이 뜬다', async () => {
  mockRequests = [request('kim', '김비누'), request('lee', '이비누')];
  mockAccept.mockImplementation((_id: string, opts: { onSuccess: () => void }) => opts.onSuccess());
  const view = await render(<ContactRequestPrompt />);
  try {
    await fireEvent.press(view.getByTestId('contact-request-accept'));
    expect(mockAccept).toHaveBeenCalledWith({ requestId: 'follow-kim-me' }, expect.anything());
    expect(useToastStore.getState().current).toBe('Friend request accepted.');
    expect(view.getByTestId('contact-request-name').props.children).toBe('이비누');
  } finally {
    await view.unmount();
  }
});

it('Decline 은 거절하고 거절 토스트', async () => {
  mockRequests = [request('kim', '김비누')];
  mockReject.mockImplementation((_id: string, opts: { onSuccess: () => void }) => opts.onSuccess());
  const view = await render(<ContactRequestPrompt />);
  try {
    await fireEvent.press(view.getByTestId('contact-request-decline'));
    expect(mockReject).toHaveBeenCalledWith({ requestId: 'follow-kim-me' }, expect.anything());
    expect(useToastStore.getState().current).toBe('Friend request declined.');
    expect(view.queryByTestId('contact-request')).toBeNull();
  } finally {
    await view.unmount();
  }
});

/** 2026-10-29 — 수락 · 거절 토스트도 언어 설정을 따른다. 영어 문구는 위 두 테스트 그대로다. */
it('한국어 화면 — 수락 · 거절 토스트도 한국어', async () => {
  useLanguageStore.setState({ language: 'ko' });
  mockRequests = [request('kim', '김비누'), request('lee', '이비누')];
  mockAccept.mockImplementation((_id: string, opts: { onSuccess: () => void }) => opts.onSuccess());
  mockReject.mockImplementation((_id: string, opts: { onSuccess: () => void }) => opts.onSuccess());
  const view = await render(<ContactRequestPrompt />);
  try {
    await fireEvent.press(view.getByTestId('contact-request-accept'));
    expect(useToastStore.getState().current).toBe('친구 요청을 수락했어요.');
    // 다음 요청(이비누)이 뜬다 — 이번엔 거절.
    expect(view.getByTestId('contact-request-name').props.children).toBe('이비누');
    await fireEvent.press(view.getByTestId('contact-request-decline'));
    expect(mockReject).toHaveBeenCalledWith({ requestId: 'follow-lee-me' }, expect.anything());
    expect(useToastStore.getState().current).toBe('친구 요청을 거절했어요.');
  } finally {
    await view.unmount();
  }
});

it('× 로 닫으면 서버 요청은 건드리지 않고, 다시 마운트(앱 재실행)해도 다시 안 뜬다', async () => {
  mockRequests = [request('kim', '김비누')];
  const view = await render(<ContactRequestPrompt />);
  try {
    await fireEvent.press(view.getByTestId('contact-request-close'));
    expect(mockAccept).not.toHaveBeenCalled();
    expect(mockReject).not.toHaveBeenCalled();
    expect(view.queryByTestId('contact-request')).toBeNull();
  } finally {
    await view.unmount();
  }
  // 재접속 = 탭 셸이 새로 마운트됨. 모달은 요청당 처음 한 번뿐이다(2026-10-22).
  const again = await render(<ContactRequestPrompt />);
  try {
    await act(async () => {});
    expect(again.queryByTestId('contact-request')).toBeNull();
  } finally {
    await again.unmount();
  }
});

it('본화면(채팅·친구 탭)이 아니면 — 모듈 등록(온보딩) 화면 등 — 띄우지 않는다', async () => {
  mockRequests = [request('kim', '김비누')];
  mockPathname = '/device-registration';
  const view = await render(<ContactRequestPrompt />);
  try {
    expect(view.queryByTestId('contact-request')).toBeNull();
  } finally {
    await view.unmount();
  }
  mockPathname = '/friends';
  const onTab = await render(<ContactRequestPrompt />);
  try {
    expect(onTab.getByTestId('contact-request-name').props.children).toBe('김비누');
  } finally {
    await onTab.unmount();
  }
});

it('온보딩 중이라 못 띄운 요청은 "본 것" 이 아니다 — 본화면에 오면 뜬다', async () => {
  mockRequests = [request('kim', '김비누')];
  mockPathname = '/device-registration';
  const blocked = await render(<ContactRequestPrompt />);
  await blocked.unmount();
  mockPathname = '/chats';
  const view = await render(<ContactRequestPrompt />);
  try {
    expect(view.getByTestId('contact-request-name').props.children).toBe('김비누');
  } finally {
    await view.unmount();
  }
});

it('나를 추가한 사람(공개 계정 · follow_state=following)은 요청이 아니라 모달을 안 띄운다 (2026-10-27)', async () => {
  mockRequests = [
    { ...request('park', '박비누'), follow_state: 'following' },
    request('kim', '김비누'),
  ];
  const view = await render(<ContactRequestPrompt />);
  try {
    // 승인할 일이 있는 요청만 — 김비누가 뜨고, 박비누는 건너뛴다.
    expect(view.getByTestId('contact-request-name').props.children).toBe('김비누');
  } finally {
    await view.unmount();
  }
});

it('나를 추가한 사람만 있으면 모달이 없다', async () => {
  mockRequests = [{ ...request('park', '박비누'), follow_state: 'following' }];
  const view = await render(<ContactRequestPrompt />);
  try {
    expect(view.queryByTestId('contact-request')).toBeNull();
  } finally {
    await view.unmount();
  }
});

/**
 * 이미 알던 사람(`new-follower-seen`)이 승인 대기로 다시 온 줄 — 새 요청이 아니라 모달을 안 띄운다.
 * 받은 요청 화면에는 남는다(그 화면 몫).
 *   - 내가 친구 삭제한 사람: 상대 줄이 남아 비공개인 내게 승인 대기로 돌아온다.
 *   - 비공개로 바꿀 때 있던 나를 추가한 사람: 전부 승인 대기로 돌아온다(모달이 줄줄이 뜨면 안 된다).
 * 탭 셸은 그 사이 다시 마운트되지 않으므로 **마운트 뒤에** 적혀도 바로 걸러야 한다.
 */
describe('이미 알던 사람이 승인 대기로 다시 온 줄', () => {
  it('마운트 뒤에 적힌 사람도 바로 거른다 — 진짜 새 요청만 뜬다', async () => {
    const me = `me${account}`;
    const view = await render(<ContactRequestPrompt />);
    try {
      expect(view.queryByTestId('contact-request')).toBeNull();
      // 친구 삭제 성공(김비누 — 아직 받은 목록에 없는 줄) · 비공개 켜기 성공(박비누 — 켜기 직전
      // 목록의 나를 추가한 사람)이 적는다. 그다음 받은 목록이 다시 온다.
      await act(async () => {
        const store = useNewFollowerSeenStore.getState();
        store.markExisting(me, 'follow-kim-me');
        // 켜기 직전에는 나를 추가한 사람(following)이던 같은 줄이다 — 줄의 정체에 상태는 안 들어간다.
        store.markSeen(me, [requestRowKey(request('park', '박비누'))]);
      });
      mockRequests = [
        request('kim', '김비누'),
        request('park', '박비누'),
        request('lee', '이비누'),
      ];
      await view.rerender(<ContactRequestPrompt />);
      expect(view.getByTestId('contact-request-name').props.children).toBe('이비누');

      // 새 요청을 닫아도 이미 알던 사람이 줄줄이 이어 뜨지 않는다.
      await fireEvent.press(view.getByTestId('contact-request-close'));
      expect(view.queryByTestId('contact-request')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('이미 알던 사람만 있으면 모달이 없다', async () => {
    useNewFollowerSeenStore.getState().markExisting(`me${account}`, 'follow-kim-me');
    mockRequests = [request('kim', '김비누')];
    const view = await render(<ContactRequestPrompt />);
    try {
      await act(async () => {});
      expect(view.queryByTestId('contact-request')).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});

/**
 * 같은 사람이 나중에 다시 보낸 요청은 새 요청이다 — 리뷰 지적(2026-10-27).
 *
 * 요청 id 는 두 사람마다 고정(`follow-{from}-{to}`)이라, 예전에는 "이미 띄움" · "이미 알던 사람" ·
 * "이번 실행에서 처리함" 기록이 전부 id 에 달려 지워진 줄보다 오래 살았다. 거절 · 상대의 추가 취소
 * 뒤 같은 사람이 다시 보낸 진짜 새 요청이 모달 없이 받은 요청에만 조용히 쌓였다. 이제 기록은 그
 * 줄(id + 만든 시각)에 달린다.
 */
describe('같은 사람이 다시 보낸 요청', () => {
  it('모달에서 거절한 뒤 같은 사람이 다시 요청하면 이번 실행 안에서도 다시 뜬다', async () => {
    const kim = request('kim', '김비누');
    mockRequests = [kim];
    mockReject.mockImplementation((_id: string, opts: { onSuccess: () => void }) =>
      opts.onSuccess(),
    );
    const view = await render(<ContactRequestPrompt />);
    try {
      await fireEvent.press(view.getByTestId('contact-request-decline'));
      expect(view.queryByTestId('contact-request')).toBeNull();
      mockRequests = [];
      await view.rerender(<ContactRequestPrompt />);

      mockRequests = [again(kim)];
      await view.rerender(<ContactRequestPrompt />);
      expect(view.getByTestId('contact-request-name').props.children).toBe('김비누');
    } finally {
      await view.unmount();
    }
  });

  it('한 번 띄운 요청이 지워진 뒤 다시 온 요청은 앱을 다시 켜도 뜬다 — 띄운 기록은 그 줄에만', async () => {
    const kim = request('kim', '김비누');
    mockRequests = [kim];
    const first = await render(<ContactRequestPrompt />);
    try {
      await fireEvent.press(first.getByTestId('contact-request-close'));
    } finally {
      await first.unmount();
    }
    // 앱이 꺼진 사이 요청 화면에서 거절했고, 같은 사람이 다시 보냈다.
    mockRequests = [again(kim)];
    const next = await render(<ContactRequestPrompt />);
    try {
      await act(async () => {});
      expect(next.getByTestId('contact-request-name').props.children).toBe('김비누');
    } finally {
      await next.unmount();
    }
  });

  it('옛 앱이 id 로만 적은 기록 — 이미 띄운 요청은 계속 안 뜨고, 그 줄이 지워진 뒤 다시 온 요청은 뜬다', async () => {
    const me = `me${account}`;
    createMMKV({ id: 'binu.contact-request' }).set(
      `contact-request.seen.${me}`,
      JSON.stringify(['follow-kim-me']),
    );
    const kim = request('kim', '김비누');
    mockRequests = [kim];
    const view = await render(<ContactRequestPrompt />);
    try {
      await act(async () => {});
      expect(view.queryByTestId('contact-request')).toBeNull();

      mockRequests = [];
      await view.rerender(<ContactRequestPrompt />);
      mockRequests = [again(kim)];
      await view.rerender(<ContactRequestPrompt />);
      expect(view.getByTestId('contact-request-name').props.children).toBe('김비누');
    } finally {
      await view.unmount();
    }
  });

  it('비공개로 바꿀 때 있던 사람을 거절한 뒤 그 사람이 다시 요청하면 모달이 뜬다', async () => {
    const me = `me${account}`;
    const kim = request('kim', '김비누');
    // 켜기 직전 목록의 나를 추가한 사람 — 켠 뒤에는 같은 줄이 승인 대기로 온다.
    useNewFollowerSeenStore.getState().markSeen(me, [requestRowKey(kim)]);
    mockRequests = [kim];
    const view = await render(<ContactRequestPrompt />);
    try {
      await act(async () => {});
      expect(view.queryByTestId('contact-request')).toBeNull();

      // 받은 요청 화면에서 거절 — 줄이 지워진 목록이 다시 온다.
      mockRequests = [];
      await view.rerender(<ContactRequestPrompt />);
      mockRequests = [again(kim)];
      await view.rerender(<ContactRequestPrompt />);
      expect(view.getByTestId('contact-request-name').props.children).toBe('김비누');
    } finally {
      await view.unmount();
    }
  });

  it('친구 삭제한 사람이 추가를 취소했다가 다시 요청하면 모달이 뜬다', async () => {
    const me = `me${account}`;
    const kim = request('kim', '김비누');
    const view = await render(<ContactRequestPrompt />);
    try {
      // 친구 삭제 성공 — 상대 줄은 서로 추가인 동안 받은 목록에 없었다.
      await act(async () => {
        useNewFollowerSeenStore.getState().markExisting(me, 'follow-kim-me');
      });
      // 삭제 뒤 다시 받은 목록 — 남은 상대 줄이 승인 대기로 온다. 새 요청이 아니다.
      mockRequests = [kim];
      await view.rerender(<ContactRequestPrompt />);
      expect(view.queryByTestId('contact-request')).toBeNull();

      // 상대가 추가를 취소했다가 다시 요청 — 같은 id, 새 줄.
      mockRequests = [];
      await view.rerender(<ContactRequestPrompt />);
      mockRequests = [again(kim, new Date(Date.now() + 60 * 60 * 1000).toISOString())];
      await view.rerender(<ContactRequestPrompt />);
      expect(view.getByTestId('contact-request-name').props.children).toBe('김비누');
    } finally {
      await view.unmount();
    }
  });
});
