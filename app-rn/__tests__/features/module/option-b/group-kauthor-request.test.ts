/**
 * 앱을 다시 켠 멤버가 남의 그룹 K_author 를 **달라고 하고**, 멤버들이 **각자 다시 뿌린다**
 * (2026-10-21 · 실기기 4대).
 *
 * ⚠️ 왜 만들었나: 그룹 K_author 는 작성자가 자기 방 화면을 열 때만 다시 뿌린다. 읽는 쪽 캐시는
 * 메모리라 앱을 다시 켜면 비고, 남들이 방을 다시 열기 전까지 그 사람들 메시지가 잠겼다 — 새
 * 메시지는 키를 기다리는 큐에 묶여 아예 안 보였다. 1:1 의 `kauthor_request` 같은 대칭이 없었다.
 */

const mockApiRequest = jest.fn(async (..._args: unknown[]) => ({}) as unknown);
jest.mock('@/api/client', () => ({
  apiClient: { request: (...args: unknown[]) => mockApiRequest(...args) },
}));

jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: { onType: () => () => undefined },
}));

const mockKAuthorSocket = { connected: true };
jest.mock('@/api/ws/kauthor-relay-socket', () => ({
  get kauthorRelaySocket() {
    return mockKAuthorSocket;
  },
}));

const mockDispatcher = { mounted: true };
jest.mock('@/features/module/option-b/kauthor-relay-dispatcher', () => ({
  get kauthorRelayDispatcher() {
    return mockDispatcher;
  },
}));

const mockRelay = jest.fn(async (..._args: unknown[]) => true);
jest.mock('@/features/module/option-b/use-group-kauthor-hydration', () => ({
  sealAndRelayKAuthor: (...args: unknown[]) => mockRelay(...args),
}));

jest.mock('@/features/module/option-b/group-secret-module-provider', () => ({
  getGroupSecretModuleClient: () => ({}),
}));

import type { WsSignalEvent } from '@/api/ws/events';
import {
  __resetGroupKAuthorRelayDedup,
  handleGroupKAuthorRequestSignal,
} from '@/features/module/option-b/app-group-kauthor-request-handler';
import {
  __resetGroupKAuthorRequestDedup,
  GROUP_KAUTHOR_REQUEST_SIGNAL,
  GROUP_KAUTHOR_REQUEST_WINDOW_MS,
  lockedMemberAuthors,
  requestGroupKAuthors,
  retryAwaitingGroupKAuthorRequests,
} from '@/features/module/option-b/group-kauthor-request-signal';
import { useGroupKAuthorSessionStore } from '@/features/module/option-b/group-kauthor-session-store';
import { useSelfSecretGroupsStore } from '@/features/module/option-b/self-secret-groups-store';
import { useCopresenceStore } from '@/features/chats/copresence-lock-store';
import { useCryptoStore } from '@/store/crypto-store';

const GID = `sg_${'a'.repeat(64)}`;

function request(over: Record<string, unknown> = {}): WsSignalEvent {
  return {
    type: 'signal',
    signal_type: GROUP_KAUTHOR_REQUEST_SIGNAL,
    sender: 'reader',
    room_id: GID,
    ...over,
  } as unknown as WsSignalEvent;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockKAuthorSocket.connected = true;
  mockDispatcher.mounted = true;
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  __resetGroupKAuthorRequestDedup();
  __resetGroupKAuthorRelayDedup();
  useSelfSecretGroupsStore.setState({ groups: new Map([[GID, ['me', 'reader', 'carol']]]) });
  useCryptoStore.setState({ identityProvider: {} as never });
});

// 키 다시 요청 타이머를 남기면 CI(`--runInBand`)에서 Jest 가 끝나지 않는다.
afterEach(() => {
  __resetGroupKAuthorRequestDedup();
});

describe('requestGroupKAuthors (읽는 쪽)', () => {
  it('방 축 신호로 보내고, 30초 안의 반복은 접는다', () => {
    expect(requestGroupKAuthors(GID, 1_000)).toBe(true);
    expect(requestGroupKAuthors(GID, 2_000)).toBe(false);
    expect(requestGroupKAuthors(GID, 1_000 + GROUP_KAUTHOR_REQUEST_WINDOW_MS + 1)).toBe(true);
    expect(mockApiRequest).toHaveBeenCalledTimes(2);
    const body = (mockApiRequest.mock.calls[0]![1] as { body: Record<string, unknown> }).body;
    expect(body).toMatchObject({ type: GROUP_KAUTHOR_REQUEST_SIGNAL, room_id: GID });
  });

  it('기다리는 작성자를 요청에 적어 보낸다 — 모르면 비워 둔다', () => {
    requestGroupKAuthors(GID, 1_000, ['carol']);
    const body = (mockApiRequest.mock.calls[0]![1] as { body: Record<string, unknown> }).body;
    expect(body.payload).toEqual({ authors: ['carol'] });
  });

  /**
   * 회귀 (2026-10-21 · 에뮬 실측): 앱을 막 켜서 소켓이 다시 붙는 순간 온 답이 사라지면, 다음
   * 트리거가 올 때까지 그 사람들 메시지가 잠긴 채였다.
   */
  it('기다리는 키가 안 오면 6초 뒤 다시 요청하고, 오면 멈춘다', () => {
    jest.useFakeTimers();
    const peek = useGroupKAuthorSessionStore.getState().peek;
    try {
      requestGroupKAuthors(GID, Date.now(), ['carol']);
      expect(mockApiRequest).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(5_000);
      expect(mockApiRequest).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(1_000);
      expect(mockApiRequest).toHaveBeenCalledTimes(2);

      useGroupKAuthorSessionStore.setState({ peek: () => ({}) as never });
      jest.advanceTimersByTime(60_000);
      expect(mockApiRequest).toHaveBeenCalledTimes(2);
    } finally {
      useGroupKAuthorSessionStore.setState({ peek });
      jest.useRealTimers();
    }
  });

  it('키를 받을 소켓이 붙는 순간 기다리던 키를 곧바로 다시 요청한다 — 이미 온 키는 빼고', () => {
    const peek = useGroupKAuthorSessionStore.getState().peek;
    try {
      requestGroupKAuthors(GID, Date.now(), ['carol']);
      retryAwaitingGroupKAuthorRequests();
      expect(mockApiRequest).toHaveBeenCalledTimes(2);

      useGroupKAuthorSessionStore.setState({ peek: () => ({}) as never });
      retryAwaitingGroupKAuthorRequests();
      expect(mockApiRequest).toHaveBeenCalledTimes(2);
    } finally {
      useGroupKAuthorSessionStore.setState({ peek });
    }
  });

  /**
   * 회귀 (2026-10-21 · 에뮬 실측): 앱을 켤 때 답을 받을 소켓이 열리기 전에 요청이 나가 답이
   * 사라졌고, 0.2초 뒤 소켓이 열려 다시 보낸 요청은 답하는 쪽의 2초 창에 걸려 무시됐다.
   */
  it('답을 받을 소켓이 닫혀 있으면 보내지 않고, 열리면 그때 보낸다', () => {
    mockKAuthorSocket.connected = false;
    expect(requestGroupKAuthors(GID, Date.now(), ['carol'])).toBe(false);
    expect(mockApiRequest).not.toHaveBeenCalled();

    mockKAuthorSocket.connected = true;
    retryAwaitingGroupKAuthorRequests();
    expect(mockApiRequest).toHaveBeenCalledTimes(1);
  });

  it('소켓이 열려 있어도 답을 받을 디스패처가 아직 안 붙었으면 보내지 않는다', () => {
    mockDispatcher.mounted = false;
    expect(requestGroupKAuthors(GID, Date.now(), ['carol'])).toBe(false);
    expect(mockApiRequest).not.toHaveBeenCalled();
    mockDispatcher.mounted = true;
    retryAwaitingGroupKAuthorRequests();
    expect(mockApiRequest).toHaveBeenCalledTimes(1);
  });

  it('끝내 안 오면 몇 번만 더 요청하고 그만둔다', () => {
    jest.useFakeTimers();
    try {
      requestGroupKAuthors(GID, Date.now(), ['carol']);
      jest.advanceTimersByTime(10 * 60_000);
      expect(mockApiRequest).toHaveBeenCalledTimes(1 + 3);
    } finally {
      jest.useRealTimers();
    }
  });

  it('비밀 그룹이 아니면 보내지 않는다', () => {
    expect(requestGroupKAuthors(`g_${'b'.repeat(64)}`)).toBe(false);
    expect(mockApiRequest).not.toHaveBeenCalled();
  });
});

describe('lockedMemberAuthors (방을 열어 둔 동안의 주기 재요청 대상)', () => {
  it('현재 멤버가 쓴 잠긴 메시지의 작성자만 — 나간 사람 · 나 · 안 잠긴 행은 뺀다', () => {
    const rows = [
      { lockedByAuthorId: 'carol' },
      { lockedByAuthorId: 'carol' },
      { lockedByAuthorId: 'leaver' }, // 나간 사람 — 일부러 잠긴 채 둔다
      { lockedByAuthorId: 'me' },
      {},
    ];
    expect(lockedMemberAuthors(rows, ['me', 'carol', 'dave'], 'me')).toEqual(['carol']);
    expect(lockedMemberAuthors(undefined, ['me'], 'me')).toEqual([]);
  });
});

describe('handleGroupKAuthorRequestSignal (멤버 쪽)', () => {
  it('멤버면 방 화면을 안 열었어도 요청한 사람에게 내 K_author 를 다시 보낸다', async () => {
    await expect(handleGroupKAuthorRequestSignal(request(), 'me', 10)).resolves.toBe(true);
    expect(mockRelay).toHaveBeenCalledWith(expect.anything(), GID, 'me', ['me', 'reader'], {});
  });

  it('같은 사람이 같은 순간에 겹쳐 보낸 요청은 한 번만 (2초 창)', async () => {
    await handleGroupKAuthorRequestSignal(request({ sender: 'reader' }), 'me', 10);
    await handleGroupKAuthorRequestSignal(request({ sender: 'reader' }), 'me', 1_500);
    expect(mockRelay).toHaveBeenCalledTimes(1);
  });

  /**
   * 회귀 (2026-10-21 · 출시 전 점검): 재접속 때 서버가 쌓아 둔 요청을 한꺼번에 다시 보내면, 멤버
   * 목록을 기다리는 동안 모두가 중복 검사를 통과해 모듈이 같은 봉인을 여러 번 했다.
   */
  it('동시에 몰려온 같은 요청도 한 번만 — 기다리기 전에 자리를 잡는다', async () => {
    const results = await Promise.all([
      handleGroupKAuthorRequestSignal(request({ sender: 'reader' }), 'me', 10),
      handleGroupKAuthorRequestSignal(request({ sender: 'reader' }), 'me', 10),
      handleGroupKAuthorRequestSignal(request({ sender: 'reader' }), 'me', 10),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(mockRelay).toHaveBeenCalledTimes(1);
  });

  it('10분 넘게 묵은 요청(재접속 때 재생)에는 답하지 않는다', async () => {
    const now = Date.parse('2026-10-21T10:00:00Z');
    const old = request({ sender: 'reader', ts: new Date(now - 11 * 60_000).toISOString() });
    await expect(handleGroupKAuthorRequestSignal(old, 'me', now)).resolves.toBe(false);
    const fresh = request({ sender: 'reader', ts: new Date(now - 30_000).toISOString() });
    await expect(handleGroupKAuthorRequestSignal(fresh, 'me', now)).resolves.toBe(true);
  });

  it('기다리는 작성자를 적어 보냈으면 그 사람만 답한다 — 모두의 모듈이 봉인하지 않게', async () => {
    await expect(
      handleGroupKAuthorRequestSignal(request({ sender: 'reader', authors: ['carol'] }), 'me', 10),
    ).resolves.toBe(false);
    await expect(
      handleGroupKAuthorRequestSignal(request({ sender: 'reader', authors: ['me'] }), 'me', 10),
    ).resolves.toBe(true);
    expect(mockRelay).toHaveBeenCalledTimes(1);
  });

  /**
   * 회귀 (2026-10-21 · 에뮬 실측): 방 단위로 접었더니, 다른 멤버의 요청에 막 답한 직후 앱을
   * 켠 사람의 요청을 건너뛰었다 — 직전 재배포는 그 사람이 붙기 전이라 못 받았고, 다음 요청까지
   * 40초 동안 내 메시지가 잠겼다.
   */
  it('직전에 다른 멤버에게 답했어도 새로 요청한 사람에게는 바로 보낸다', async () => {
    await handleGroupKAuthorRequestSignal(request({ sender: 'carol' }), 'me', 10);
    await handleGroupKAuthorRequestSignal(request({ sender: 'reader' }), 'me', 500);
    expect(mockRelay).toHaveBeenCalledTimes(2);
    expect(mockRelay).toHaveBeenLastCalledWith(expect.anything(), GID, 'me', ['me', 'reader'], {});
  });

  /**
   * 회귀 (2026-10-21 · 2차 QA): "내 메시지 잠금" 을 켜고 방을 나갔는데, 상대가 키를 달라고
   * 하면 그대로 다시 보내 잠금이 몇 초 만에 풀렸다.
   */
  it('잠금을 켠 방인데 내가 그 방에 없으면 답하지 않는다', async () => {
    useCopresenceStore.setState({ mine: { [GID]: true } });
    try {
      await expect(handleGroupKAuthorRequestSignal(request(), 'me', 10)).resolves.toBe(false);
      expect(mockRelay).not.toHaveBeenCalled();
    } finally {
      useCopresenceStore.setState({ mine: {} });
    }
  });

  it('멤버가 아닌 사람의 요청에는 보내지 않는다', async () => {
    mockApiRequest.mockResolvedValueOnce([{ username: 'me', nickname: '나', role: 'member' }]);
    await expect(
      handleGroupKAuthorRequestSignal(request({ sender: 'stranger' }), 'me', 10),
    ).resolves.toBe(false);
    expect(mockRelay).not.toHaveBeenCalled();
  });

  it('내 요청이 되돌아온 것 · 멤버가 아닌 방 · 다른 신호는 무시한다', async () => {
    await handleGroupKAuthorRequestSignal(request({ sender: 'me' }), 'me');
    useSelfSecretGroupsStore.setState({ groups: new Map([[GID, ['reader', 'carol']]]) });
    await handleGroupKAuthorRequestSignal(request(), 'me');
    await handleGroupKAuthorRequestSignal(request({ signal_type: 'gkek_request' }), 'me');
    expect(mockRelay).not.toHaveBeenCalled();
  });

  it('다시 뿌리기에 실패하면(모듈 없음) 다음 요청에 다시 시도한다', async () => {
    mockRelay.mockResolvedValueOnce(false);
    await handleGroupKAuthorRequestSignal(request(), 'me', 10);
    await handleGroupKAuthorRequestSignal(request(), 'me', 20);
    expect(mockRelay).toHaveBeenCalledTimes(2);
  });

  it('멤버 목록을 모르면(재시작 뒤 방을 안 열었음) 서버 목록으로 채운다', async () => {
    useSelfSecretGroupsStore.setState({ groups: new Map() });
    mockApiRequest.mockResolvedValueOnce([
      { username: 'me', nickname: '나', role: 'member' },
      { username: 'reader', nickname: '리더', role: 'member' },
    ]);
    await expect(handleGroupKAuthorRequestSignal(request(), 'me', 10)).resolves.toBe(true);
    expect(mockRelay).toHaveBeenCalledWith(expect.anything(), GID, 'me', ['me', 'reader'], {});
  });
});
