import {
  addFriendErrorMessage,
  addFriendErrorToKorean,
  displayName,
  friendCountLabel,
  initials,
  partitionFriends,
} from '@/features/friends/friends-model';
import { useLanguageStore } from '@/features/i18n/language-store';
import type { FriendSummary } from '@/api/schemas/friends';

function friend(over: Partial<FriendSummary>): FriendSummary {
  return {
    user_id: 'u1',
    username: 'alice',
    nickname: 'Alice',
    profile_image_url: null,
    is_favorite: false,
    is_online: false,
    ...over,
  };
}

describe('friends-model', () => {
  it('displayName prefers nickname, falls back to username', () => {
    expect(displayName({ nickname: 'Al', username: 'alice' })).toBe('Al');
    expect(displayName({ nickname: '  ', username: 'alice' })).toBe('alice');
  });

  it('initials takes up to 2 uppercased chars, ? when blank', () => {
    expect(initials('alice')).toBe('AL');
    expect(initials('밥')).toBe('밥');
    expect(initials('   ')).toBe('?');
  });

  it('partitionFriends splits favorites from the rest, preserving order', () => {
    const list = [
      friend({ user_id: 'a', is_favorite: true }),
      friend({ user_id: 'b' }),
      friend({ user_id: 'c', is_favorite: true }),
    ];
    const { favorites, others } = partitionFriends(list);
    expect(favorites.map((f) => f.user_id)).toEqual(['a', 'c']);
    expect(others.map((f) => f.user_id)).toEqual(['b']);
  });

  it('friendCountLabel formats the legacy "친구 N" label', () => {
    expect(friendCountLabel(0)).toBe('친구 0');
    expect(friendCountLabel(3)).toBe('친구 3');
  });
});

describe('addFriendErrorToKorean', () => {
  it('maps already-friend / duplicate', () => {
    expect(addFriendErrorToKorean('API 400: already friends')).toBe(
      '이미 친구이거나 요청을 보낸 사용자입니다.',
    );
  });
  it('maps user-not-found', () => {
    expect(addFriendErrorToKorean('API 404: user not found')).toBe(
      // 친구추가 축이 아이디 → 고유번호(@핸들)로 바뀌었다. 안내도 그 축을 따른다.
      '해당 고유번호의 사용자를 찾을 수 없습니다.',
    );
  });
  it('maps network/reachability', () => {
    expect(addFriendErrorToKorean('Could not reach the server is running')).toBe(
      '서버에 연결할 수 없습니다. 네트워크 상태를 확인해 주세요.',
    );
  });
  it('falls back to a generic Korean message', () => {
    expect(addFriendErrorToKorean('API 500: boom')).toBe(
      '친구 추가에 실패했습니다. 잠시 후 다시 시도해 주세요.',
    );
  });
});

describe('addFriendErrorMessage (QR 친구 추가 토스트, #167)', () => {
  const RAW = [
    'API 400: already friends',
    'API 404: user not found',
    'Could not reach the server is running',
    'API 500: boom',
  ];

  afterEach(() => {
    useLanguageStore.setState({ language: 'en' });
  });

  it('uses the same judgement in English by default', () => {
    expect(RAW.map(addFriendErrorMessage)).toEqual([
      "You're already friends or have already sent a request.",
      "Couldn't find this user.",
      'Could not reach the server. Check your network connection.',
      "Couldn't add the contact. Please try again later.",
    ]);
  });

  it('is the Add Contact Korean copy once Korean is chosen', () => {
    useLanguageStore.setState({ language: 'ko' });
    expect(RAW.map(addFriendErrorMessage)).toEqual(RAW.map(addFriendErrorToKorean));
  });
});
