/**
 * 사라지는 메시지 — 시그널 해석과 삭제 대상.
 *
 * ⚠️ 회귀 방어 1: 수신측이 **비밀 저장소만** 지우고 있었다. 그래서 일반채팅에 사라지는
 * 메시지를 걸면 시그널은 오는데 아무것도 안 지워졌다(설정은 켜지는데 아무 일도 안
 * 일어나는 상태). 방 종류를 시그널에 실어야 지울 곳을 안다.
 *
 * ⚠️ 회귀 방어 2: 그 다음엔 1:1 저장소 **둘만** 봤다. 그룹 메시지는
 * `normal_group_messages`(`useNormalGroupStore`)에 사는데 거기를 안 봐서, 그룹에서는
 * 타이머가 돌아도 지울 행을 못 찾았다 — 말풍선도 DB row 도 남는데 사용자는 사라진
 * 줄 알았다. 아래 라우팅 단언이 그 상태로 되돌아가는 걸 막는다.
 */

import {
  deleteDisappearedMessage,
  parseDisappearIsGroup,
  parseDisappearIsSecret,
  parseDisappearSeconds,
} from '@/features/chats/disappearing-messages';

const mockGroupDelete = jest.fn(async () => undefined);
const mockNormalDelete = jest.fn(async () => undefined);
const mockSecretDelete = jest.fn(async () => undefined);

jest.mock('@/features/chats/normal-group-store-instance', () => ({
  useNormalGroupStore: { getState: () => ({ deleteMessage: mockGroupDelete }) },
}));
jest.mock('@/features/chats/normal-signal-message-store-instance', () => ({
  useNormalSignalMessageStore: { getState: () => ({ deleteMessage: mockNormalDelete }) },
}));
jest.mock('@/features/chats/secret-signal-message-store-instance', () => ({
  useSecretSignalMessageStore: { getState: () => ({ deleteMessage: mockSecretDelete }) },
}));

describe('parseDisappearSeconds', () => {
  it('양수만 타이머로 인정한다', () => {
    expect(parseDisappearSeconds({ seconds: 5 })).toBe(5);
  });

  it('0 · 음수 · 비정상 값은 타이머 없음으로 본다', () => {
    // 잘못된 값으로 즉시 삭제해 버리면 사용자는 메시지가 사라진 이유를 알 수 없다.
    expect(parseDisappearSeconds({ seconds: 0 })).toBe(0);
    expect(parseDisappearSeconds({ seconds: -3 })).toBe(0);
    expect(parseDisappearSeconds({ seconds: '5' })).toBe(0);
    expect(parseDisappearSeconds({})).toBe(0);
  });
});

describe('parseDisappearIsSecret', () => {
  it('명시된 값을 그대로 쓴다', () => {
    expect(parseDisappearIsSecret({ is_secret: false })).toBe(false);
    expect(parseDisappearIsSecret({ is_secret: true })).toBe(true);
  });

  it('필드가 없으면 비밀방으로 본다 (구버전 발신자 호환)', () => {
    // 이 필드가 생기기 전 발신자는 비밀방에서만 사라지는 메시지를 보냈다.
    expect(parseDisappearIsSecret({})).toBe(true);
  });
});

describe('parseDisappearIsGroup', () => {
  it('명시된 값을 그대로 쓴다', () => {
    expect(parseDisappearIsGroup({ is_group: true })).toBe(true);
    expect(parseDisappearIsGroup({ is_group: false })).toBe(false);
  });

  it('필드가 없거나 이상하면 undefined — "모름" 이다', () => {
    // false 로 퉁치면 구버전 발신자가 보낸 그룹 메시지를 1:1 저장소에서만 찾다가
    // 못 지운다. 모를 땐 모른다고 넘겨야 아래 fan-out 이 걸린다.
    expect(parseDisappearIsGroup({})).toBeUndefined();
    expect(parseDisappearIsGroup({ is_group: 'true' })).toBeUndefined();
  });
});

describe('deleteDisappearedMessage · 저장소 라우팅', () => {
  beforeEach(() => {
    mockGroupDelete.mockClear();
    mockNormalDelete.mockClear();
    mockSecretDelete.mockClear();
  });

  it('그룹이면 그룹 저장소에서 지운다 (1:1 저장소는 건드리지 않는다)', () => {
    // 이게 이 파일의 핵심 회귀 방어다 — 그룹 메시지는 normal_group_messages 에 산다.
    deleteDisappearedMessage('g-1', 'm-1', false, true);

    expect(mockGroupDelete).toHaveBeenCalledWith('g-1', 'm-1');
    expect(mockNormalDelete).not.toHaveBeenCalled();
    expect(mockSecretDelete).not.toHaveBeenCalled();
  });

  it('비밀 그룹도 같은 그룹 저장소다 (비밀 1:1 저장소가 아니다)', () => {
    // 비밀 그룹은 use-secret-group.ts 가 useNormalGroupStore 를 쓴다 —
    // 그룹 경로에서 isSecret 은 저장소 선택에 아무 영향이 없어야 한다.
    deleteDisappearedMessage('g-2', 'm-2', true, true);

    expect(mockGroupDelete).toHaveBeenCalledWith('g-2', 'm-2');
    expect(mockSecretDelete).not.toHaveBeenCalled();
  });

  it('일반 1:1 은 그대로 일반 1:1 저장소만 본다 (회귀 방어)', () => {
    deleteDisappearedMessage('r-1', 'm-3', false, false);

    expect(mockNormalDelete).toHaveBeenCalledWith('r-1', 'm-3');
    expect(mockGroupDelete).not.toHaveBeenCalled();
    expect(mockSecretDelete).not.toHaveBeenCalled();
  });

  it('비밀 1:1 은 그대로 비밀 저장소만 본다 (회귀 방어)', () => {
    deleteDisappearedMessage('r-2', 'm-4', true, false);

    expect(mockSecretDelete).toHaveBeenCalledWith('r-2', 'm-4');
    expect(mockGroupDelete).not.toHaveBeenCalled();
    expect(mockNormalDelete).not.toHaveBeenCalled();
  });

  it('방 종류를 모르면 그룹·1:1 둘 다 시도한다', () => {
    // 호출부(스레드 4종·수신 핸들러)가 아직 isGroup 을 안 넘기는 동안에도 그룹이
    // 실제로 사라지게 하려는 의도적 fan-out. 없는 id 삭제는 어디서든 no-op 이다.
    deleteDisappearedMessage('x-1', 'm-5', false);

    expect(mockGroupDelete).toHaveBeenCalledWith('x-1', 'm-5');
    expect(mockNormalDelete).toHaveBeenCalledWith('x-1', 'm-5');
    expect(mockSecretDelete).not.toHaveBeenCalled();
  });

  it('저장소가 reject 해도 밖으로 던지지 않는다', async () => {
    // 타이머 콜백에서 도는 코드라 unhandled rejection 이 되면 앱이 죽는다.
    mockGroupDelete.mockRejectedValueOnce(new Error('not bound'));

    expect(() => {
      deleteDisappearedMessage('g-3', 'm-6', false, true);
    }).not.toThrow();
    await Promise.resolve();
  });
});
