/**
 * 판정 입력 `[prev]` — 이 방의 가장 최근 글(보내는 중인 내 글 · 가린 글 · 글이 아닌 것은 뺀다).
 */
import type { LimeRoomMessage } from '@/features/assistant/companion/use-lime-room';
import { encodeTtlBodyText } from '@/features/chats/normal-ttl-body-codec';
import { latestPrevMessage } from '@/features/policy/check/prev-message';

function msg(over: Partial<LimeRoomMessage>): LimeRoomMessage {
  return { messageId: 'm-1', senderId: 'bob', bodyText: '안녕', timestamp: 1, ...over };
}

it('최신이 앞인 목록에서 첫 글 — 보낸 사람이 나면 me, 아니면 peer', () => {
  expect(
    latestPrevMessage(
      [msg({ messageId: 'm-2', senderId: 'Alice', bodyText: '내 글' }), msg({})],
      'alice',
    ),
  ).toEqual({ sender: 'me', text: '내 글' });
  expect(latestPrevMessage([msg({})], 'alice')).toEqual({ sender: 'peer', text: '안녕' });
});

it('보내는 중인 글 · 가린 글은 건너뛴다', () => {
  const list = [
    msg({ messageId: 'local-1', senderId: 'alice', bodyText: '보내는 중' }),
    msg({ messageId: 'm-3', bodyText: null }),
    msg({ messageId: 'm-2', bodyText: '그 사건 어떻게 돼 가?' }),
  ];
  expect(latestPrevMessage(list, 'alice')).toEqual({
    sender: 'peer',
    text: '그 사건 어떻게 돼 가?',
  });
});

it('사라지는 글 껍질은 벗긴다', () => {
  expect(latestPrevMessage([msg({ bodyText: encodeTtlBodyText(3, '잠깐만') })], 'alice')).toEqual({
    sender: 'peer',
    text: '잠깐만',
  });
});

it('없으면 null', () => {
  expect(latestPrevMessage([], 'alice')).toBeNull();
  expect(latestPrevMessage([msg({ bodyText: '   ' })], 'alice')).toBeNull();
});
