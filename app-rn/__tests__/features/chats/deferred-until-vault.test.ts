/**
 * 볼트가 열리기 전에 도착한 비밀 1:1 프레임 (2026-10-21 · 아이폰 실측).
 *
 * 앱을 켜면 소켓이 볼트보다 먼저 붙어 비밀 프레임이 NO-ACK 로 떨어진다. 서버는 새 소켓이
 * 붙을 때만 큐를 다시 보내는데 볼트가 열려도 소켓은 그대로라, 그 메시지가 다음 재접속까지
 * 안 보였다. 그래서 들고 있다가 볼트가 열린 구독에서 다시 처리한다 — 여기선 그 보관함의 계약.
 */

import {
  __resetDeferredUntilVault,
  drainDeferredUntilVault,
  rememberDeferredUntilVault,
  type WsMessageDeliveryEvent,
} from '@/features/chats/normal-message-ws';

const frame = (id: string) =>
  ({
    type: 'message',
    delivery_receipt_id: id,
    envelope_base64: 'AA==',
    kind: 'secret',
  }) as unknown as WsMessageDeliveryEvent;

beforeEach(() => __resetDeferredUntilVault());

it('도착 순서대로 꺼내고, 꺼내면 비운다', () => {
  rememberDeferredUntilVault(frame('r1'));
  rememberDeferredUntilVault(frame('r2'));
  expect(drainDeferredUntilVault().map((f) => f.delivery_receipt_id)).toEqual(['r1', 'r2']);
  expect(drainDeferredUntilVault()).toEqual([]);
});

it('같은 봉투가 다시 와도(재접속 재전송) 한 번만 들고 있는다', () => {
  rememberDeferredUntilVault(frame('r1'));
  rememberDeferredUntilVault(frame('r1'));
  expect(drainDeferredUntilVault()).toHaveLength(1);
});

it('무한히 쌓지 않는다 — 넘치면 서버 재전송(재접속)에 맡긴다', () => {
  for (let i = 0; i < 600; i++) rememberDeferredUntilVault(frame(`r${i}`));
  expect(drainDeferredUntilVault()).toHaveLength(500);
});
