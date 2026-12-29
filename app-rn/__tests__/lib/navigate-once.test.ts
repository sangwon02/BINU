/**
 * 연속 탭 접기.
 *
 * ⚠️ 회귀 방어: 목록에서 방을 두 번 빠르게 누르면 채팅 화면이 두 겹 쌓인다. 겉보기엔
 * 한 번 들어간 것 같은데 뒤로가기를 두 번 눌러야 하고, 비밀번호가 걸린 방이면 층마다
 * 게이트가 있어 **비밀번호를 두 번 물어본다**. 설정 버튼도 같아서, 두 번 눌리면
 * 설정 화면이 두 겹 — 탭 줄이 두 번 들어가 보인다. 그게 이 가드가 막는 것이다.
 *
 * 반대로 다른 방으로 옮기는 건 막으면 안 된다 — "탭이 씹히는" 더 나쁜 경험이 된다.
 */

const mockPush = jest.fn();
const mockNavigate = jest.fn();
jest.mock('expo-router', () => ({
  router: {
    push: (...args: unknown[]) => mockPush(...args),
    navigate: (...args: unknown[]) => mockNavigate(...args),
  },
}));

// eslint-disable-next-line import/first
import { router } from 'expo-router';
// eslint-disable-next-line import/first
import {
  allowNavigate,
  installNavigateGuard,
  NAVIGATE_DEBOUNCE_MS,
  pushOnce,
  resetNavigateGuard,
} from '@/lib/navigate-once';

beforeEach(() => {
  resetNavigateGuard();
  mockPush.mockClear();
  mockNavigate.mockClear();
});

describe('allowNavigate', () => {
  it('첫 이동은 허용한다', () => {
    expect(allowNavigate('r_1', 1000)).toBe(true);
  });

  it('같은 방으로의 연속 탭은 한 번만 통과한다', () => {
    expect(allowNavigate('r_1', 1000)).toBe(true);
    expect(allowNavigate('r_1', 1100)).toBe(false);
    expect(allowNavigate('r_1', 1400)).toBe(false);
  });

  it('창이 지나면 같은 방도 다시 허용한다 (나갔다 다시 들어가기)', () => {
    expect(allowNavigate('r_1', 1000)).toBe(true);
    expect(allowNavigate('r_1', 1000 + NAVIGATE_DEBOUNCE_MS)).toBe(true);
  });

  it('다른 방으로 옮기는 건 창과 무관하게 허용한다', () => {
    expect(allowNavigate('r_1', 1000)).toBe(true);
    expect(allowNavigate('r_2', 1010)).toBe(true);
    expect(allowNavigate('r_3', 1020)).toBe(true);
  });

  it('다른 방을 거쳐 돌아오면 다시 허용한다', () => {
    expect(allowNavigate('r_1', 1000)).toBe(true);
    expect(allowNavigate('r_2', 1010)).toBe(true);
    expect(allowNavigate('r_1', 1020)).toBe(true);
  });
});

describe('pushOnce', () => {
  it('설정 버튼을 연타해도 한 번만 이동한다 (탭 줄이 두 겹으로 보이던 것)', () => {
    pushOnce('/settings');
    pushOnce('/settings');
    pushOnce('/settings');
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith('/settings');
  });

  // 대화 탭 헤더와 친구 탭 헤더에 설정 버튼이 따로 있다. 가드가 모듈 전역이라
  // 경로가 같으면 서로 다른 화면에서 눌러도 한 번으로 접힌다.
  it('다른 화면의 같은 경로 버튼끼리도 접힌다', () => {
    pushOnce('/settings');
    pushOnce('/settings');
    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  it('다른 경로는 막지 않는다', () => {
    pushOnce('/settings');
    pushOnce('/profile');
    expect(mockPush).toHaveBeenCalledTimes(2);
  });
});

// ⚠️ 이 describe 는 **맨 마지막**이어야 한다 — 설치는 되돌릴 수 없어서, 이 뒤의
// 테스트는 전부 가드가 씌워진 router 를 보게 된다.
describe('installNavigateGuard (앱 전역)', () => {
  beforeAll(() => {
    installNavigateGuard();
    installNavigateGuard(); // 두 번 불려도 한 겹 — Fast Refresh 재평가
  });

  it('pushOnce 를 안 쓰는 버튼도 연타하면 한 번만 쌓인다', () => {
    router.push('/profile');
    router.push('/profile');
    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  it('{ pathname, params } 형태도 같은 대상이면 접는다', () => {
    const href = { pathname: '/friend/[friendId]', params: { friendId: 'bob' } } as const;
    router.push(href);
    router.push(href);
    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  it('다른 친구 프로필은 막지 않는다', () => {
    router.push('/friend/bob');
    router.push('/friend/alice');
    expect(mockPush).toHaveBeenCalledTimes(2);
  });

  it('navigate 도 같은 규칙이다', () => {
    router.navigate('/search');
    router.navigate('/search');
    expect(mockNavigate).toHaveBeenCalledTimes(1);
  });

  // pushOnce 가 통과시킨 이동을 바로 뒤의 전역 가드가 "연속" 으로 보고 삼키면 안 된다.
  it('pushOnce 는 전역 가드와 겹쳐도 첫 번째는 통과한다', () => {
    pushOnce('/settings');
    pushOnce('/settings');
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith('/settings');
  });
});
