/**
 * 차단 목록 동기 사본 (2026-10-27) — React 밖의 메시지 수신 경로가 "이 사람은 차단했다" 를
 * 바로 물어볼 수 있어야 한다. 서버 목록으로 갈아 끼우고, 차단 · 해제는 목록을 다시 받기 전에
 * 바로 반영하고, 로그아웃이면 비운다.
 */
import { act, renderHook } from '@testing-library/react-native';

import {
  BLOCK_STATE,
  blockStateFor,
  clearAllBlockedUsers,
  isBlockedUser,
  useBlockState,
  useBlockedUsersStore,
} from '@/features/friends/blocked-users-store';

beforeEach(() => clearAllBlockedUsers());

describe('useBlockedUsersStore', () => {
  it('서버 목록으로 갈아 끼운다 — 받았다는 표시도 남는다', () => {
    expect(useBlockedUsersStore.getState().loaded).toBe(false);
    useBlockedUsersStore.getState().replaceAll([{ username: 'u_a' }, { username: 'u_b' }]);
    expect(isBlockedUser('u_a')).toBe(true);
    expect(isBlockedUser('u_c')).toBe(false);
    expect(useBlockedUsersStore.getState().loaded).toBe(true);

    useBlockedUsersStore.getState().replaceAll([{ username: 'u_c' }]);
    expect(isBlockedUser('u_a')).toBe(false);
    expect(isBlockedUser('u_c')).toBe(true);
  });

  it('차단 · 해제를 바로 반영하고, 대소문자는 가리지 않는다', () => {
    useBlockedUsersStore.getState().add('U_A');
    expect(isBlockedUser('u_a')).toBe(true);
    useBlockedUsersStore.getState().remove('u_a');
    expect(isBlockedUser('U_A')).toBe(false);
  });

  it('같은 값을 또 넣거나 없는 값을 빼면 상태를 바꾸지 않는다(구독자가 다시 안 그려진다)', () => {
    useBlockedUsersStore.getState().add('u_a');
    const before = useBlockedUsersStore.getState().usernames;
    useBlockedUsersStore.getState().add('u_a');
    useBlockedUsersStore.getState().remove('u_zz');
    expect(useBlockedUsersStore.getState().usernames).toBe(before);
  });

  it('빈 값 · 없는 값은 차단이 아니다', () => {
    useBlockedUsersStore.getState().add('');
    expect(isBlockedUser('')).toBe(false);
    expect(isBlockedUser(null)).toBe(false);
    expect(isBlockedUser(undefined)).toBe(false);
  });

  it('reset 은 다 비우고 받지 않은 상태로 돌린다(로그아웃)', () => {
    useBlockedUsersStore.getState().replaceAll([{ username: 'u_a' }]);
    useBlockedUsersStore.getState().reset();
    expect(isBlockedUser('u_a')).toBe(false);
    expect(useBlockedUsersStore.getState().loaded).toBe(false);
  });
});

/**
 * 계정별 저장분 (2026-10-27) — 앱을 새로 켜면 메시지 소켓이 서버 차단 목록(`/me` → `/blocks`)보다
 * 먼저 대기열을 쏟아 낸다. 계정을 아는 순간 저장분을 동기로 올려 그 사이에도 거른다.
 */
describe('useBlockedUsersStore · 계정별 저장분', () => {
  it('받은 목록 · 차단 · 해제가 저장돼, RAM 을 비워도(앱 재실행 · 로그아웃) 같은 계정이면 이어진다', () => {
    const store = useBlockedUsersStore.getState();
    store.hydrate('u_me');
    store.replaceAll([{ username: 'u_a' }, { username: 'u_b' }]);
    useBlockedUsersStore.getState().add('U_C');
    useBlockedUsersStore.getState().remove('u_b');

    useBlockedUsersStore.getState().reset();
    expect(isBlockedUser('u_a')).toBe(false);

    useBlockedUsersStore.getState().hydrate('u_me');
    expect(isBlockedUser('u_a')).toBe(true);
    expect(isBlockedUser('u_c')).toBe(true);
    expect(isBlockedUser('u_b')).toBe(false);
    // 저장분은 서버 목록이 아니다 — 받으면 그걸로 갈아 끼운다.
    expect(useBlockedUsersStore.getState().loaded).toBe(false);
  });

  it('계정마다 따로 — 다른 계정의 저장분은 안 올라온다', () => {
    useBlockedUsersStore.getState().hydrate('u_me');
    useBlockedUsersStore.getState().replaceAll([{ username: 'u_a' }]);

    useBlockedUsersStore.getState().hydrate('u_other');
    expect(isBlockedUser('u_a')).toBe(false);
  });

  it('같은 계정으로 다시 hydrate 해도 RAM 을 덮지 않는다', () => {
    useBlockedUsersStore.getState().hydrate('u_me');
    useBlockedUsersStore.getState().replaceAll([{ username: 'u_a' }]);
    useBlockedUsersStore.getState().hydrate('u_me');
    expect(isBlockedUser('u_a')).toBe(true);
    expect(useBlockedUsersStore.getState().loaded).toBe(true);
  });

  it('계정을 알기 전에 서버 목록을 받았으면 저장분으로 덮지 않고 그 목록을 저장한다', () => {
    useBlockedUsersStore.getState().hydrate('u_me');
    useBlockedUsersStore.getState().replaceAll([{ username: 'u_old' }]);
    useBlockedUsersStore.getState().reset();

    useBlockedUsersStore.getState().replaceAll([{ username: 'u_new' }]);
    useBlockedUsersStore.getState().hydrate('u_me');
    expect(isBlockedUser('u_new')).toBe(true);
    expect(isBlockedUser('u_old')).toBe(false);

    useBlockedUsersStore.getState().reset();
    useBlockedUsersStore.getState().hydrate('u_me');
    expect(isBlockedUser('u_new')).toBe(true);
  });

  it('전체 삭제(다른 계정 로그인)는 저장분까지 지운다', () => {
    useBlockedUsersStore.getState().hydrate('u_me');
    useBlockedUsersStore.getState().replaceAll([{ username: 'u_a' }]);
    clearAllBlockedUsers();
    expect(useBlockedUsersStore.getState().account).toBeNull();

    useBlockedUsersStore.getState().hydrate('u_me');
    expect(isBlockedUser('u_a')).toBe(false);
  });
});

/**
 * 차단 상태 — 확실(confirmed) · 저장분뿐(saved) · 아님(none) (2026-10-29).
 *
 * 로그아웃은 RAM 만 비워서, 그 사이 다른 기기에서 풀어도 이 기기 저장분에는 남는다. 메시지를 버리는
 * 것 같은 되돌릴 수 없는 일은 확실할 때만 한다 — 이번 세션에 받은 서버 목록 · 이 기기에서 방금 차단.
 */
describe('useBlockedUsersStore · 차단 상태', () => {
  function savedOnly(usernames: string[]): void {
    useBlockedUsersStore.getState().hydrate('u_me');
    useBlockedUsersStore.getState().replaceAll(usernames.map((username) => ({ username })));
    useBlockedUsersStore.getState().reset();
    useBlockedUsersStore.getState().hydrate('u_me');
  }

  it('저장분에서만 온 이름은 saved — 서버 목록이 오면 그 목록대로 confirmed · none', () => {
    savedOnly(['u_a', 'u_b']);
    expect(blockStateFor('u_a')).toBe(BLOCK_STATE.saved);
    expect(blockStateFor('U_B')).toBe(BLOCK_STATE.saved);
    expect(blockStateFor('u_c')).toBe(BLOCK_STATE.none);
    // isBlockedUser 는 예전처럼 저장분도 차단으로 본다(화면 표시용).
    expect(isBlockedUser('u_a')).toBe(true);

    // 다른 기기에서 u_b 를 풀었다 — 서버 목록이 이긴다.
    useBlockedUsersStore.getState().replaceAll([{ username: 'u_a' }]);
    expect(blockStateFor('u_a')).toBe(BLOCK_STATE.confirmed);
    expect(blockStateFor('u_b')).toBe(BLOCK_STATE.none);
  });

  it('이번 세션에 이 기기에서 차단하면 서버 목록 전이라도 confirmed — 저장분에 이미 있어도', () => {
    savedOnly(['u_a']);
    useBlockedUsersStore.getState().add('u_new');
    useBlockedUsersStore.getState().add('U_A');
    expect(blockStateFor('u_new')).toBe(BLOCK_STATE.confirmed);
    expect(blockStateFor('u_a')).toBe(BLOCK_STATE.confirmed);

    // 풀면 아니다. 로그아웃(reset) · 계정 바꿈(hydrate)은 "이번 세션" 도 비운다.
    useBlockedUsersStore.getState().remove('u_new');
    expect(blockStateFor('u_new')).toBe(BLOCK_STATE.none);
    useBlockedUsersStore.getState().reset();
    useBlockedUsersStore.getState().hydrate('u_me');
    expect(blockStateFor('u_a')).toBe(BLOCK_STATE.saved);
  });

  it('빈 값은 none', () => {
    expect(blockStateFor('')).toBe(BLOCK_STATE.none);
    expect(blockStateFor(null)).toBe(BLOCK_STATE.none);
    expect(blockStateFor(undefined)).toBe(BLOCK_STATE.none);
  });

  it('useBlockState — 서버 목록이 오면 다시 그려진다', async () => {
    savedOnly(['u_a']);
    const { result } = await renderHook(() => useBlockState('u_a'));
    expect(result.current).toBe(BLOCK_STATE.saved);
    await act(async () => {
      useBlockedUsersStore.getState().replaceAll([]);
    });
    expect(result.current).toBe(BLOCK_STATE.none);
  });
});
