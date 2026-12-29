/**
 * PC 비누 · 휴대폰의 "PC 로 보낼 목록" — 앱을 껐다 켜도 남는다.
 *
 * MMKV 는 암호화가 없어서 **원문 · 열쇠는 넣지 않는다.** 메시지 id · 상대 아이디 · (봉인한 뒤에는) 이미 암호문인
 * 봉투만 둔다. 원문은 봉인할 때 암호화된 메시지 DB 에서 다시 읽는다.
 *
 * 내 PC 가 부탁한 일(relay · command)도 여기 둔다 — 봉투는 한 번 열면 다시 못 열어서, 연결이 끊겼다고 서버가
 * 다시 주기를 기다릴 수 없다.
 *
 * 봉인한 봉투는 서버가 받을 때까지 **같은 바이트로** 다시 올린다. 응답만 잃어버린 경우 서버는 'duplicate' 로
 * 같은 봉투를 갖고 있으므로 세션이 어긋나지 않는다. 다시 봉인하는 건 서버가 확실히 안 받았을 때(409 · 4xx)뿐이다.
 */

import { createMMKV } from 'react-native-mmkv';

import type { DeviceEnvelopeOut } from './device-api';
import type { DeviceRoomCommandBody } from './device-message-protocol';

export interface PcSyncItem {
  /**
   * direct = 내가 휴대폰에서 보낸 1:1, forward = 휴대폰이 받은 1:1 을 내 PC 로 전달,
   * failed = 내 PC 가 부탁한 대신 보내기(send_command)가 실패했다고 내 PC 들에 알림,
   * group = 내가 휴대폰에서 보낸 일반 단톡 글(멤버들의 PC · 내 PC), group_forward = 휴대폰이 받은 단톡 글을 내 PC 로,
   * room = 내 PC 가 부탁한 단톡 만들기 · 초대 · 나가기의 결과, settings = 가리기 설정 · 모듈 번호(봉인할 때 읽는다),
   * poke = 콕 채팅 열쇠(peer = 내가 찌른 사람 · 콕 채팅 방 id, 열쇠는 봉인할 때 SecureStore 에서 읽는다).
   * 할 일 — relay = 내 PC 가 쓴 단톡 글을 옛 앱 멤버에게, command = 단톡 만들기 · 초대 · 나가기.
   */
  kind:
    | 'direct'
    | 'forward'
    | 'failed'
    | 'group'
    | 'group_forward'
    | 'room'
    | 'settings'
    | 'poke'
    | 'relay'
    | 'command';
  /** 1:1 상대 — 단톡이면 방 id(`g_…`). */
  peer: string;
  /** group — 보낸 때의 멤버(나 포함 가능). 이 사람들의 PC 에 사본을 보낸다. relay — 아직 못 받은 사람. */
  members?: string[];
  /** command 만. 방 열쇠는 빼고 넣는다(SecureStore 에 있다). */
  command?: DeviceRoomCommandBody;
  /** room 만 — 했는가 · 초대하지 못한 사람. */
  result?: { ok: boolean; failed?: string[] };
  /** 말풍선 id (16바이트 hex). */
  id: string;
  /**
   * 평범한 글이라 PC 에 원문을 줘도 되는가 — 넣을 때 정한다. 타이머 · 보낼 때의 모듈 보호는 DB 본문에 안 남아서
   * 나중에 DB 만 보고는 알 수 없다.
   */
  plain: boolean;
  /** 사라지는 메시지면 몇 초 — DB 본문에는 안 남을 수 있어 넣을 때 적는다. */
  ttlSec?: number;
  /** group 만 — 내 PC 가 부탁한 글의 사본. 그사이 지워졌어도(사라지는 메시지) PC 에 '보냈다' 는 알린다. */
  forPc?: true;
  at: number;
  tries: number;
  nextAt: number;
  sealed?: { etags: Record<string, string>; envelopes: DeviceEnvelopeOut[]; fresh: string[] };
}

export interface PcOutboxStorage {
  getString(key: string): string | undefined;
  set(key: string, value: string): void;
  remove(key: string): void;
  clearAll(): void;
}

let storage: PcOutboxStorage | null = null;
const outboxStorage = (): PcOutboxStorage => (storage ??= createMMKV({ id: 'binu.pc-outbox' }));

export function setPcOutboxStorageForTests(s: PcOutboxStorage): void {
  storage = s;
}

const keyOf = (username: string) => `outbox:${username}`;

export function loadPcOutbox(username: string): PcSyncItem[] {
  try {
    const raw = outboxStorage().getString(keyOf(username));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as PcSyncItem[]) : [];
  } catch {
    return [];
  }
}

export function savePcOutbox(username: string, items: PcSyncItem[]): void {
  if (items.length === 0) outboxStorage().remove(keyOf(username));
  else outboxStorage().set(keyOf(username), JSON.stringify(items));
}

/** 서버 PC 기능이 켜져 있다고 확인한 계정인가 — 꺼진 서버(지금 운영)에서는 목록을 쌓지 않는다. */
export function loadPcSyncActive(username: string): boolean {
  try {
    return outboxStorage().getString(`active:${username}`) === '1';
  } catch {
    return false;
  }
}

export function savePcSyncActive(username: string, on: boolean): void {
  if (on) outboxStorage().set(`active:${username}`, '1');
  else outboxStorage().remove(`active:${username}`);
}

/** 로그아웃 — 이전 계정의 상대 아이디 · 봉투가 남지 않게. */
export function clearPcOutbox(): void {
  outboxStorage().clearAll();
}
