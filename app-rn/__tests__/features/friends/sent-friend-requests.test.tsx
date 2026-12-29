/**
 * "보낸 요청" 목록 — 시트를 닫은 뒤에도 내가 누구에게 요청을 보냈는지 남는가.
 *
 * ⚠️ 회귀 (2026-08-18): 요청을 보내고 나면 앱 어디에도 흔적이 없었다. 서버에는
 * 데이터가 처음부터 있었고(Follow 행) **받은 쪽 조회 경로만** 있었다 —
 * `GET /friends/requests` 는 나를 향한 요청만 내려준다. 거울상 엔드포인트
 * `GET /friends/requests/sent` 를 신설하고 화면에 붙였다.
 *
 * ⚠️ RNTL v14 에서 `render` 는 async 다 — await 필수 (chats-home-redesign 규율).
 */

import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';

import { friendsKeys } from '@/api/hooks/useFriends';
import type { FriendRequest } from '@/api/schemas/friends';
import { endpoints, publicPaths } from '@/api/endpoints';
import { FriendRequestsView } from '@/features/friends/components/friend-requests-view';
import { friendHandle } from '@/features/friends/friends-model';
import { useLanguageStore } from '@/features/i18n/language-store';

function request(over: Partial<FriendRequest> = {}): FriendRequest {
  return {
    request_id: 'follow-me-bob',
    from_user_id: 'bob',
    username: 'bob',
    handle: 'user_bb22bb',
    nickname: 'Bob',
    status: 'pending',
    follow_state: 'pending',
    created_at: '2026-08-18T04:00:00.000Z',
    ...over,
  };
}

function renderFriends(over: { requests?: FriendRequest[]; sentRequests?: FriendRequest[] }) {
  return render(
    <FriendRequestsView
      requests={over.requests ?? []}
      sentRequests={over.sentRequests ?? []}
      isSubmitting={false}
      onAccept={() => {}}
      onReject={() => {}}
      onBack={() => {}}
    />,
  );
}

describe('보낸 요청 · 계약', () => {
  it('전용 엔드포인트가 있고 로그인이 필요하다', () => {
    expect(endpoints.friendRequestsSent).toBe('/friends/requests/sent');
    // 내가 누구에게 요청을 보냈는지는 남에게 보일 정보가 아니다.
    expect(publicPaths).not.toContain(endpoints.friendRequestsSent);
  });

  it('쿼리 키가 받은 요청의 하위가 아니다 — prefix 로 조용히 딸려오면 안 된다', () => {
    // 하위 키로 두면 requests() 무효화가 이것까지 무효화하는데, 그 연결이 코드
    // 어디에도 안 보인다. 나중에 requests() 키를 바꾸면 소리 없이 끊긴다.
    const sent = friendsKeys.sentRequests() as readonly string[];
    const incoming = friendsKeys.requests() as readonly string[];
    expect(sent.slice(0, incoming.length)).not.toEqual([...incoming]);
  });
});

describe('friendHandle', () => {
  it('핸들이 있으면 핸들을 쓴다 — username 은 난수라 사람이 못 읽는다', () => {
    expect(friendHandle({ username: 'uxe99po2s1p6x', handle: 'user_ab12cd' })).toBe('user_ab12cd');
  });

  it('legacy 행(handle=null)은 아이디로 떨어진다', () => {
    expect(friendHandle({ username: 'tester1', handle: null })).toBe('tester1');
  });

  it('공백만 있는 핸들도 아이디로 떨어진다', () => {
    expect(friendHandle({ username: 'tester1', handle: '  ' })).toBe('tester1');
  });
});

describe('FriendRequestsView · 보낸 요청 구역 (2026-10-22 친구 탭에서 옮김)', () => {
  it('보낸 요청이 있으면 목록에 상대 계정이 뜬다', async () => {
    const view = await renderFriends({ sentRequests: [request()] });

    expect(view.getByTestId('sent-request-follow-me-bob')).toBeTruthy();
    expect(view.getByText('Bob')).toBeTruthy();
    // 난수 아이디가 아니라 @핸들이 보여야 한다.
    expect(view.getByText('@user_bb22bb')).toBeTruthy();

    await view.unmount();
  });

  it('보낸 요청에는 수락/거절이 없다 — 내가 할 수 있는 일이 없다', async () => {
    const view = await renderFriends({ sentRequests: [request()] });

    expect(view.queryByTestId('accept-follow-me-bob')).toBeNull();
    expect(view.queryByTestId('reject-follow-me-bob')).toBeNull();
    expect(view.getByText('Pending')).toBeTruthy();

    await view.unmount();
  });

  it('보낸 요청이 없으면 구역 자체가 없다', async () => {
    const view = await renderFriends({ sentRequests: [] });

    expect(view.queryByTestId('sent-request-follow-me-bob')).toBeNull();

    await view.unmount();
  });

  it('받은 요청과 보낸 요청이 같이 있어도 서로 섞이지 않는다', async () => {
    const view = await renderFriends({
      requests: [request({ request_id: 'follow-carol-me', username: 'carol', nickname: 'Carol' })],
      sentRequests: [request()],
    });

    // 받은 쪽에만 수락/거절이 붙는다.
    expect(view.getByTestId('accept-follow-carol-me')).toBeTruthy();
    expect(view.queryByTestId('accept-follow-me-bob')).toBeNull();
    expect(view.getByTestId('sent-request-follow-me-bob')).toBeTruthy();

    await view.unmount();
  });

  it('받은 요청 행도 난수 아이디 대신 @핸들을 쓴다', async () => {
    // 같은 회귀가 받은 쪽에도 있었다 — `@{request.username}` 을 그대로 그렸다.
    const view = await renderFriends({
      requests: [request({ username: 'uxe99po2s1p6x', handle: 'user_ab12cd' })],
    });

    expect(view.getByText('@user_ab12cd')).toBeTruthy();
    expect(view.queryByText('@uxe99po2s1p6x')).toBeNull();

    await view.unmount();
  });
});

describe('FriendRequestsView · 받은 요청', () => {
  it('수락·거절 버튼이 request_id 로 콜백하고, 상태메시지를 그린다', async () => {
    const onAccept = jest.fn();
    const onReject = jest.fn();
    const view = await render(
      <FriendRequestsView
        requests={[request({ request_id: 'r7', bio: '오늘도 평화' })]}
        sentRequests={[]}
        isSubmitting={false}
        onAccept={onAccept}
        onReject={onReject}
        onBack={() => {}}
      />,
    );
    try {
      expect(view.getByText('오늘도 평화')).toBeTruthy();
      await fireEvent.press(view.getByTestId('accept-r7'));
      expect(onAccept).toHaveBeenCalledWith('r7');
      await fireEvent.press(view.getByTestId('reject-r7'));
      expect(onReject).toHaveBeenCalledWith('r7');
    } finally {
      await view.unmount();
    }
  });

  it('요청이 하나도 없으면 빈 화면 안내', async () => {
    const view = await renderFriends({});
    try {
      expect(view.getByTestId('friend-requests-empty')).toBeTruthy();
    } finally {
      await view.unmount();
    }
  });
});

/**
 * 한쪽 추가 (2026-10-27) — 구역이 셋: 받은 요청 → 나를 추가한 사람(나도 추가 · 삭제) → 보낸 요청
 * (취소). 옛 서버는 가운데 구역이 비고 취소 버튼도 안 넘어와 예전 두 구역 그대로다.
 */
describe('FriendRequestsView · 세 구역', () => {
  const follower = request({
    request_id: 'follow-dave-me',
    username: 'dave',
    handle: 'davy',
    nickname: 'Dave',
    follow_state: 'following',
  });
  const incoming = request({ request_id: 'follow-carol-me', username: 'carol', nickname: 'Carol' });
  const sent = request();

  it('순서는 받은 요청 → 나를 추가한 사람 → 보낸 요청', async () => {
    const view = await render(
      <FriendRequestsView
        requests={[incoming]}
        followers={[follower]}
        sentRequests={[sent]}
        isSubmitting={false}
        onAccept={() => {}}
        onReject={() => {}}
        onFollowBack={() => {}}
        onRemoveFollower={() => {}}
        onBack={() => {}}
      />,
    );
    try {
      // 구역 제목은 "제목 + 라임 숫자" 한 줄이다 — 화면에 그려진 순서대로 모은다.
      const titles = view
        .getAllByText(/^(Received|Added You|Sent) 1$/)
        .map((node) => String(node.props.children[0]));
      expect(titles).toEqual(['Received', 'Added You', 'Sent']);
    } finally {
      await view.unmount();
    }
  });

  it('나를 추가한 사람 — 나도 추가는 그 줄을, 삭제는 그 요청 id 를 넘긴다', async () => {
    const onFollowBack = jest.fn();
    const onRemoveFollower = jest.fn();
    const view = await render(
      <FriendRequestsView
        requests={[]}
        followers={[follower]}
        sentRequests={[]}
        isSubmitting={false}
        onAccept={() => {}}
        onReject={() => {}}
        onFollowBack={onFollowBack}
        onRemoveFollower={onRemoveFollower}
        onBack={() => {}}
      />,
    );
    try {
      // 요청이 아니다 — 수락/거절이 아니라 나도 추가/삭제다.
      expect(view.queryByTestId('accept-follow-dave-me')).toBeNull();
      await fireEvent.press(view.getByTestId('follow-back-follow-dave-me'));
      expect(onFollowBack).toHaveBeenCalledWith(follower);
      await fireEvent.press(view.getByTestId('remove-follower-follow-dave-me'));
      expect(onRemoveFollower).toHaveBeenCalledWith('follow-dave-me');
    } finally {
      await view.unmount();
    }
  });

  it('보낸 요청 — 취소 콜백이 오면 Pending 대신 취소 버튼', async () => {
    const onCancelSent = jest.fn();
    const view = await render(
      <FriendRequestsView
        requests={[]}
        sentRequests={[sent]}
        isSubmitting={false}
        onAccept={() => {}}
        onReject={() => {}}
        onCancelSent={onCancelSent}
        onBack={() => {}}
      />,
    );
    try {
      expect(view.queryByText('Pending')).toBeNull();
      await fireEvent.press(view.getByTestId('cancel-sent-follow-me-bob'));
      expect(onCancelSent).toHaveBeenCalledWith(sent);
    } finally {
      await view.unmount();
    }
  });

  it('줄을 누르면 그 사람 프로필로 — username 을 넘긴다', async () => {
    const onOpenPerson = jest.fn();
    const view = await render(
      <FriendRequestsView
        requests={[incoming]}
        followers={[follower]}
        sentRequests={[sent]}
        isSubmitting={false}
        onAccept={() => {}}
        onReject={() => {}}
        onOpenPerson={onOpenPerson}
        onBack={() => {}}
      />,
    );
    try {
      await fireEvent.press(view.getByTestId('open-request-person-follow-carol-me'));
      await fireEvent.press(view.getByTestId('open-request-person-follow-dave-me'));
      await fireEvent.press(view.getByTestId('open-request-person-follow-me-bob'));
      expect(onOpenPerson.mock.calls.map((call) => call[0])).toEqual(['carol', 'dave', 'bob']);
    } finally {
      await view.unmount();
    }
  });

  it('한국어 구역 제목', async () => {
    useLanguageStore.setState({ language: 'ko' });
    const view = await render(
      <FriendRequestsView
        requests={[incoming]}
        followers={[follower]}
        sentRequests={[sent]}
        isSubmitting={false}
        onAccept={() => {}}
        onReject={() => {}}
        onFollowBack={() => {}}
        onRemoveFollower={() => {}}
        onBack={() => {}}
      />,
    );
    try {
      expect(view.getByText(/받은 요청/)).toBeTruthy();
      expect(view.getByText(/나를 추가한 사람/)).toBeTruthy();
      expect(view.getByText(/보낸 요청/)).toBeTruthy();
      expect(view.getByText('나도 추가')).toBeTruthy();
    } finally {
      await view.unmount();
      useLanguageStore.setState({ language: 'en' });
    }
  });
});
