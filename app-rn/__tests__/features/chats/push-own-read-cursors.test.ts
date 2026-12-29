/**
 * 이 휴대폰만 아는 내 읽은 곳을 올린다 — 인터넷이 끊긴 채 읽고 방을 나가면 서버가 몰라 내 PC 에 안 읽음이 남았다.
 */

import { ApiRequestError } from '@/api/client';
import { postSignalRequest } from '@/api/hooks/useMessages';
import { pushOwnReadCursors } from '@/features/chats/push-own-read-cursors';
import { useReadReceiptStore } from '@/features/chats/read-receipt-store';
import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';

jest.mock('@/api/hooks/useMessages', () => ({
  ...jest.requireActual('@/api/hooks/useMessages'),
  postSignalRequest: jest.fn(),
}));
const post = jest.mocked(postSignalRequest);

const GROUP = 'g_' + 'c'.repeat(64);
const sent = () =>
  post.mock.calls.map(([v]) => [
    v.peerUserId ?? v.roomId,
    (v.payload as { up_to_ts: number }).up_to_ts,
  ]);
const read = (room: string, who: string, at: number) =>
  useReadReceiptStore.getState().noteRead(room, who, at);

beforeEach(async () => {
  post.mockReset().mockResolvedValue({ status: 'ok' } as never);
  await useReadReceiptStore.getState().clearAll();
});

it('raises only the normal rooms the server is behind on, never secret rooms', async () => {
  read('bobby', 'Alice', 100); // 서버가 모른다
  read('carol', 'alice', 50); // 서버가 이미 안다
  read('dave', 'dave', 70); // 상대가 읽은 것 — 내 것이 아니다
  read(GROUP, 'alice', 30);
  read(secretDirectRoomId('alice', 'bobby'), 'alice', 999);
  read('sg_' + 'd'.repeat(64), 'alice', 999);

  const known = new Map([
    ['carol', 50],
    [GROUP, 20],
  ]);
  await pushOwnReadCursors('alice', known);
  expect(sent().sort()).toEqual([
    ['bobby', 100],
    [GROUP, 30],
  ]);

  // 다시 붙어도 같은 값은 안 올리고, 더 읽은 것만 올린다.
  post.mockClear();
  read('bobby', 'alice', 120);
  await pushOwnReadCursors('alice', known);
  expect(sent()).toEqual([['bobby', 120]]);
});

it('skips a room the server refuses, but stops and retries next time when the network is down', async () => {
  read('blocked', 'erin', 10);
  read('later', 'erin', 20);
  post.mockRejectedValueOnce(new ApiRequestError(403, 'recipient_private'));
  post.mockRejectedValueOnce(new ApiRequestError(0, 'request timed out'));
  await pushOwnReadCursors('erin', new Map());
  expect(sent()).toEqual([
    ['blocked', 10],
    ['later', 20],
  ]);

  post.mockClear();
  await pushOwnReadCursors('erin', new Map());
  expect(sent()).toEqual([['later', 20]]);
});
