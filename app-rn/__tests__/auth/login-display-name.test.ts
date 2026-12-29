/**
 * 로그인 응답의 **표시명**이 스토어에 들어가야 한다.
 *
 * ⚠️ 회귀 방어: 예전엔 canonical username 을 nickname 자리에도 넣었다. 그때는 아이디가
 * 사용자가 정한 값이라 티가 안 났는데, 아이디를 서버 생성값(u+12자)으로 바꾼 뒤로
 * **친구 탭 내 카드·채팅 탭 내 카드·설정·내 말풍선에 난수가 이름으로 떴다.**
 *
 * 그리고 전화번호를 아이디 · 표시명 자리에 쓰면 안 된다 — 표시명은 화면이 그대로 그리는
 * 자리고, 아이디는 서버 등록(user_id)에 쓰인다. 휴대폰 로그인(2026-10-27)은 인증 중에
 * 스토어를 아예 건드리지 않는다.
 */

import { phoneAuthVerifyAction } from '@/features/auth/auth-actions';

interface StoreCall {
  username: string;
  nickname: string;
  handle?: string;
}

function makeDeps(response: Record<string, unknown>) {
  const authenticated: StoreCall[] = [];
  const begun: { username: string; nickname: string }[] = [];
  const failed: { username: string; nickname: string }[] = [];
  const state = {
    authenticated: async (session: StoreCall) => {
      authenticated.push(session);
    },
    beginAuth: (username: string, nickname: string) => {
      begun.push({ username, nickname });
    },
    failed: async (username: string, nickname: string) => {
      failed.push({ username, nickname });
    },
  };
  return {
    deps: {
      client: { request: async () => response },
      store: { getState: () => state },
    } as never,
    authenticated,
    begun,
    failed,
  };
}

describe('phoneAuthVerifyAction · 표시명', () => {
  it('서버가 준 nickname 을 표시명으로 쓴다 — 아이디가 아니다', async () => {
    const { deps, authenticated } = makeDeps({
      status: 'LOGGED_IN',
      access_token: 'tok',
      username: 'uxe99po2s1p6x',
      nickname: 'test_A',
      handle: 'user_vrp47j',
    });

    await phoneAuthVerifyAction(deps, '01034995811', '123456');

    expect(authenticated).toHaveLength(1);
    expect(authenticated[0]?.username).toBe('uxe99po2s1p6x');
    expect(authenticated[0]?.nickname).toBe('test_A');
    expect(authenticated[0]?.handle).toBe('user_vrp47j');
  });

  it('nickname 이 없으면 아이디로 폴백한다 — 로그인 자체는 막지 않는다', async () => {
    const { deps, authenticated } = makeDeps({
      status: 'LOGGED_IN',
      access_token: 'tok',
      username: 'Bob',
    });

    await phoneAuthVerifyAction(deps, '01034995811', '123456');

    expect(authenticated[0]?.nickname).toBe('Bob');
    expect(authenticated[0]?.handle).toBeUndefined();
  });

  it('공백뿐인 nickname 은 없는 것으로 본다', async () => {
    const { deps, authenticated } = makeDeps({
      status: 'LOGGED_IN',
      access_token: 'tok',
      username: 'Bob',
      nickname: '   ',
    });

    await phoneAuthVerifyAction(deps, '01034995811', '123456');

    expect(authenticated[0]?.nickname).toBe('Bob');
  });
});

describe('phoneAuthVerifyAction · 전화번호 노출', () => {
  it('beginAuth 를 부르지 않는다 — 번호가 아이디 · 표시명 자리에 들어가지 않는다', async () => {
    const { deps, begun, authenticated } = makeDeps({
      status: 'LOGGED_IN',
      access_token: 'tok',
      username: 'uxe99po2s1p6x',
      nickname: 'test_A',
    });

    await phoneAuthVerifyAction(deps, '010-3499-5811', '123456');

    expect(begun).toHaveLength(0);
    expect(authenticated[0]?.username).not.toContain('5811');
    expect(authenticated[0]?.nickname).not.toContain('5811');
  });

  it('응답에 아이디가 없으면 번호로 폴백하지 않고 실패로 남긴다', async () => {
    const { deps, authenticated, failed } = makeDeps({
      status: 'LOGGED_IN',
      access_token: 'tok',
      nickname: 'test_A',
    });

    expect(await phoneAuthVerifyAction(deps, '010-3499-5811', '123456')).toEqual({
      kind: 'cancelled',
    });

    expect(authenticated).toHaveLength(0);
    expect(failed).toEqual([{ username: '', nickname: '' }]);
  });
});
