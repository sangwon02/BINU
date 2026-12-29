/**
 * 단톡 프레임을 내 세션으로 못 열었을 때 — 세션 재수립 요청 **뒤에** 그 방 키를 다시 요청한다
 * (2026-11-11 · 운영 단톡 "서로 안 보임").
 *
 * - 키가 필요한 이쪽이 요청한다 — 상대가 먼저 최신 키를 밀어 보내면 옛 앱은 아직 못 연 앞 메시지를 버린다.
 * - 양쪽이 동시에 이 길로 오면 둘 다 새 세션을 먼저 맺으려다 엇갈린다 → 아이디가 앞인 쪽만 바로,
 *   뒤인 쪽은 5초 뒤에 요청한다.
 * - 상대가 옛 앱이면 첫 요청이 10초 중복 억제에 걸릴 수 있어 12초 뒤 한 번 더 요청한다.
 * - 비밀 단톡(`sg_`)은 K_author 경로라 요청하지 않는다.
 */
const mockOrder: string[] = [];
jest.mock('@/features/chats/normal-message-api', () => ({
  ...jest.requireActual('@/features/chats/normal-message-api'),
  requestSessionReset: jest.fn(async (peer: string) => {
    mockOrder.push(`reset:${peer}`);
  }),
  fetchIdentityPub: jest.fn(async () => null),
}));
jest.mock('@/features/chats/normal-group-api', () => ({
  ...jest.requireActual('@/features/chats/normal-group-api'),
  requestSenderKeyDist: jest.fn(async (groupId: string, peer: string) => {
    mockOrder.push(`key:${groupId}:${peer}`);
  }),
}));
jest.mock('@/features/chats/session-reset-request-handler', () => ({
  ...jest.requireActual('@/features/chats/session-reset-request-handler'),
  dropPeerSessionsLocally: jest.fn(async () => {}),
}));

// eslint-disable-next-line import/first
import * as groupApi from '@/features/chats/normal-group-api';
// eslint-disable-next-line import/first
import {
  KEY_REQUEST_RETRY_MS,
  KEY_REQUEST_TIEBREAK_MS,
  __resetGroupSessionResetDedup,
  handleGroupPeerSessionLost,
} from '@/features/chats/normal-group-subscription';
// eslint-disable-next-line import/first
import { useAuthStore } from '@/store/auth-store';

const GID = `g_${'b'.repeat(64)}`;

async function settle(ms = 0): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  jest.advanceTimersByTime(ms);
  await Promise.resolve();
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockOrder.length = 0;
  __resetGroupSessionResetDedup();
});
afterEach(() => {
  jest.useRealTimers();
});

it('아이디가 앞이면 세션 재수립 요청 뒤 바로 그 방 키를 요청하고, 12초 뒤 한 번 더 요청한다', async () => {
  useAuthStore.setState({ username: 'alice' });
  handleGroupPeerSessionLost('bob', GID);
  await settle(0);
  expect(mockOrder).toEqual(['reset:bob', `key:${GID}:bob`]);
  await settle(KEY_REQUEST_RETRY_MS);
  expect(mockOrder).toEqual(['reset:bob', `key:${GID}:bob`, `key:${GID}:bob`]);
});

it('아이디가 뒤면 5초 기다렸다 요청한다 — 양쪽이 한꺼번에 새 세션을 맺지 않게', async () => {
  useAuthStore.setState({ username: 'zed' });
  handleGroupPeerSessionLost('bob', GID);
  await settle(KEY_REQUEST_TIEBREAK_MS - 1);
  expect(mockOrder).toEqual(['reset:bob']);
  await settle(1);
  expect(mockOrder).toEqual(['reset:bob', `key:${GID}:bob`]);
});

it('비밀 단톡이면 키는 요청하지 않는다', async () => {
  useAuthStore.setState({ username: 'alice' });
  handleGroupPeerSessionLost('bob', `sg_${'c'.repeat(64)}`);
  await settle(KEY_REQUEST_TIEBREAK_MS + KEY_REQUEST_RETRY_MS);
  expect(mockOrder).toEqual(['reset:bob']);
  expect(groupApi.requestSenderKeyDist).not.toHaveBeenCalled();
});

it('방을 모르면(옛 호출) 세션 재수립만 한다', async () => {
  useAuthStore.setState({ username: 'alice' });
  handleGroupPeerSessionLost('bob');
  await settle(KEY_REQUEST_TIEBREAK_MS + KEY_REQUEST_RETRY_MS);
  expect(mockOrder).toEqual(['reset:bob']);
});

it('재수립 요청이 실패하면 키도 요청하지 않고, 던지지 않는다', async () => {
  useAuthStore.setState({ username: 'alice' });
  const api = jest.requireMock('@/features/chats/normal-message-api') as {
    requestSessionReset: jest.Mock;
  };
  api.requestSessionReset.mockRejectedValueOnce(new Error('offline'));
  expect(() => handleGroupPeerSessionLost('bob', GID)).not.toThrow();
  await settle(KEY_REQUEST_TIEBREAK_MS + KEY_REQUEST_RETRY_MS);
  expect(groupApi.requestSenderKeyDist).not.toHaveBeenCalled();
});
