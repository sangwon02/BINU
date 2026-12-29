/**
 * 비밀방 — 보내다 앱이 꺼진 내 메시지 (2026-10-22 · 5대 실측).
 *
 * 다시 켜고 방을 연 직후엔 내 K_author 를 받아 오는 중이라 내 행이 잠겨(본문 null) 읽혔고, 그대로
 * 계획하면 "본문 없는 행" 으로 보고 175통을 전부 실패로 돌렸다. 잠긴 내 미전송이 있으면 키를
 * 기다렸다 다시 읽는다.
 */

import { hasLockedOwnUnsent, waitUntil } from '@/features/chats/in-flight-sends';

const row = (over: Record<string, unknown>) => ({
  messageId: 'a',
  senderId: 'me',
  status: 'pending',
  bodyText: null as string | null,
  timestamp: 1,
  ...over,
});

describe('hasLockedOwnUnsent', () => {
  it('내가 보내다 만, 본문이 잠긴 행이 있으면 true', () => {
    expect(hasLockedOwnUnsent([row({ lockedByAuthorId: 'me' })], 'me')).toBe(true);
  });

  it('남의 잠긴 행 · 이미 나간 행 · 본문이 풀린 행은 아니다', () => {
    expect(hasLockedOwnUnsent([row({ senderId: 'bob', lockedByAuthorId: 'bob' })], 'me')).toBe(
      false,
    );
    expect(hasLockedOwnUnsent([row({ status: 'sent', lockedByAuthorId: 'me' })], 'me')).toBe(false);
    expect(hasLockedOwnUnsent([row({ bodyText: 'hi' })], 'me')).toBe(false);
  });
});

describe('waitUntil', () => {
  it('참이 되면 true, 시간이 지나면 false', async () => {
    let n = 0;
    await expect(waitUntil(() => ++n >= 3, 1_000, 1)).resolves.toBe(true);
    await expect(waitUntil(() => false, 20, 5)).resolves.toBe(false);
  });
});
