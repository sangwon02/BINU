/**
 * 친구 요청을 **보낸 뒤** 화면에 흔적이 남는가.
 *
 * ⚠️ 회귀 (2026-08-18): 요청이 성공하면 시트가 그냥 닫혔다. 보냈는지도, 누구에게
 * 갔는지도 알 수 없었다 — 사용자 제보: "친구 추가를 보내도 내가 친구 추가를
 * 보냈다는게 UI에서는 안뜬다".
 *
 * 이 화면은 **입력 축과 표시 축이 다르다.** 사람은 `@user_ab12cd`(핸들) 또는
 * 아이디를 넣는데, 서버는 그것으로 계정을 찾아 **닉네임까지** 실어 돌려준다
 * (`serialize_friend_request` 는 target_user 를 직렬화). 그래서 "내가 의도한
 * 사람에게 갔는가" 는 응답을 보여줘야만 확인된다.
 *
 * ⚠️ RNTL v14 에서 `render` 는 async 다 — await 필수 (chats-home-redesign 규율).
 */

import { render } from '@testing-library/react-native';
import React from 'react';

import { AddFriendView } from '@/features/friends/components/add-friend-view';
import { describeSentFriendRequest } from '@/features/friends/friends-model';
import { useLanguageStore } from '@/features/i18n/language-store';

describe('describeSentFriendRequest', () => {
  it('보낸 상대의 닉네임과 @핸들을 함께 알려준다', () => {
    const notice = describeSentFriendRequest({
      username: 'uxe99po2s1p6x',
      handle: 'user_ab12cd',
      nickname: '테스트A',
      status: 'pending',
    });

    expect(notice.alreadySent).toBe(false);
    expect(notice.title).toBe('Friend request sent');
    expect(notice.displayName).toBe('테스트A');
    // 난수 아이디만 보여주면 누구에게 보냈는지 사람이 못 읽는다.
    expect(notice.handleLabel).toBe('@user_ab12cd');
  });

  it('이미 보낸 요청은 새 요청과 다르게 말한다 — 서버가 status=already 로 구분한다', () => {
    const notice = describeSentFriendRequest({
      username: 'uxe99po2s1p6x',
      handle: 'user_ab12cd',
      nickname: '테스트A',
      status: 'already',
    });

    expect(notice.alreadySent).toBe(true);
    expect(notice.title).toBe('Friend request already sent');
    // 회귀 지점: 두 번 눌렀을 때 처음과 문구가 같으면 "안 보내진 건가" 로 읽힌다.
    expect(notice.title).not.toBe('Friend request sent');
  });

  it('한국어 모드 제목 · 설명은 예전 그대로다', () => {
    useLanguageStore.setState({ language: 'ko' });
    try {
      const sent = describeSentFriendRequest({ username: 'u1', nickname: 'A', status: 'pending' });
      expect(sent.title).toBe('친구 요청을 보냈어요');
      expect(sent.description).toBe('상대가 수락하면 친구 목록에 나타나요.');
      const already = describeSentFriendRequest({
        username: 'u1',
        nickname: 'A',
        status: 'already',
      });
      expect(already.title).toBe('이미 보낸 친구 요청이에요');
      expect(already.description).toBe(
        '아직 상대가 수락하지 않았어요. 수락하면 친구 목록에 나타나요.',
      );
    } finally {
      useLanguageStore.setState({ language: 'en' });
    }
  });

  it('handle 이 없는 legacy 행은 아이디로 떨어진다', () => {
    const notice = describeSentFriendRequest({
      username: 'tester1',
      handle: null,
      nickname: '테스터',
      status: 'pending',
    });

    expect(notice.handleLabel).toBe('@tester1');
  });

  it('닉네임이 비어 아이디로 떨어지면 같은 문자열을 두 줄 쓰지 않는다', () => {
    const notice = describeSentFriendRequest({
      username: 'tester1',
      handle: null,
      nickname: '   ',
      status: 'pending',
    });

    expect(notice.displayName).toBe('tester1');
    expect(notice.handleLabel).toBeNull();
  });
});

function renderSheet(sentNotice: ReturnType<typeof describeSentFriendRequest> | null) {
  return render(
    <AddFriendView
      username=""
      errorMessage={null}
      isSubmitting={false}
      sentNotice={sentNotice}
      confirming={false}
      onRequestConfirm={() => {}}
      onCancelConfirm={() => {}}
      target={{ name: null, handle: '', statusMessage: null, imageUri: null }}
      onUsernameChange={() => {}}
      onSubmit={() => {}}
      onDismiss={() => {}}
    />,
  );
}

describe('AddFriendView · 보낸 뒤 화면', () => {
  it('보내기 전에는 입력 폼이다', async () => {
    const view = await renderSheet(null);

    expect(view.getByTestId('add-friend-username')).toBeTruthy();
    expect(view.queryByTestId('add-friend-sent')).toBeNull();

    await view.unmount();
  });

  it('보낸 뒤에는 닫지 않고 상대 계정을 보여준다', async () => {
    const view = await renderSheet(
      describeSentFriendRequest({
        username: 'uxe99po2s1p6x',
        handle: 'user_ab12cd',
        nickname: '테스트A',
        status: 'pending',
      }),
    );

    // 2026-08 목업: 전체 화면이 아니라 **모달**로 뜬다. 입력 폼은 뒤에 그대로 남는다.
    expect(view.getByTestId('add-friend-sent')).toBeTruthy();
    // ⚠️ 문구는 목업 그대로 정적이다(2026-08-20 결정). 한때 여기에 "…sent to 테스트A"
    // 로 상대를 실었지만 목업 문구가 아니라 되돌렸다. 누구에게 보냈는지는 친구
    // 목록의 **보낸 요청** 구역이 계속 보여 준다(sent-friend-requests.test.tsx).
    expect(view.getAllByText('Your request has been sent\nsuccessfully.').length).toBeGreaterThan(
      0,
    );
    expect(view.queryByText(/테스트A/)).toBeNull();

    await view.unmount();
  });

  it('이미 보낸 요청이면 제목으로 구분한다 (본문은 같다)', async () => {
    const view = await renderSheet(
      describeSentFriendRequest({
        username: 'uxe99po2s1p6x',
        handle: 'user_ab12cd',
        nickname: '테스트A',
        status: 'already',
      }),
    );

    // 회귀 지점: 두 번 눌렀을 때 처음과 문구가 같으면 "안 보내진 건가" 로 읽힌다.
    expect(view.getAllByText('Request Already Sent').length).toBeGreaterThan(0);

    await view.unmount();
  });

  it('닫는 길은 Done 하나다 (목업의 유일한 동작)', async () => {
    const view = await renderSheet(
      describeSentFriendRequest({
        username: 'tester1',
        handle: 'user_ab12cd',
        nickname: '테스터',
        status: 'pending',
      }),
    );

    expect(view.getByTestId('add-friend-done')).toBeTruthy();
    expect(view.queryByTestId('add-friend-send-another')).toBeNull();

    await view.unmount();
  });
});

/**
 * 한쪽 추가 (2026-10-27) — 공개 계정은 요청이 아니라 바로 추가된다. 결과 상태(`follow_state`)마다
 * 다른 말을 한다. 옛 서버는 그 칸이 없어 위 문구 그대로다.
 */
describe('describeSentFriendRequest · 추가 결과', () => {
  afterEach(() => useLanguageStore.setState({ language: 'en' }));

  it('following — "추가했어요 · 이제 메시지를 보낼 수 있어요"', () => {
    useLanguageStore.setState({ language: 'ko' });
    const notice = describeSentFriendRequest({
      username: 'u1',
      nickname: 'A',
      status: 'pending',
      follow_state: 'following',
    });
    expect(notice.followState).toBe('following');
    expect(notice.title).toBe('추가했어요');
    expect(notice.description).toBe('이제 메시지를 보낼 수 있어요.');
  });

  it('following + already — "이미 추가했어요"', () => {
    useLanguageStore.setState({ language: 'ko' });
    const notice = describeSentFriendRequest({
      username: 'u1',
      nickname: 'A',
      status: 'already',
      follow_state: 'following',
    });
    expect(notice.alreadySent).toBe(true);
    expect(notice.title).toBe('이미 추가했어요');
  });

  it('friend — "친구가 됐어요"', () => {
    useLanguageStore.setState({ language: 'ko' });
    const notice = describeSentFriendRequest({
      username: 'u1',
      nickname: 'A',
      status: 'pending',
      follow_state: 'friend',
    });
    expect(notice.title).toBe('친구가 됐어요');
  });

  it('friend + already(이미 친구를 다시 추가) — "이미 친구예요", 새로 친구가 됐다고 하지 않는다', () => {
    useLanguageStore.setState({ language: 'ko' });
    const notice = describeSentFriendRequest({
      username: 'u1',
      nickname: 'A',
      status: 'already',
      follow_state: 'friend',
    });
    expect(notice.alreadySent).toBe(true);
    expect(notice.title).toBe('이미 친구예요');
    expect(notice.description).toBe('서로 추가한 친구예요.');
  });

  it('pending(비공개 계정) — 예전 요청 문구', () => {
    const notice = describeSentFriendRequest({
      username: 'u1',
      nickname: 'A',
      status: 'pending',
      follow_state: 'pending',
    });
    expect(notice.followState).toBe('pending');
    expect(notice.title).toBe('Friend request sent');
  });
});
