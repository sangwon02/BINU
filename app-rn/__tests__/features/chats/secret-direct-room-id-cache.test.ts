/**
 * 비밀 1:1 방 id · **해시 재계산 회귀 가드**.
 *
 * 방 id 는 `sd_` + sha256(방장|상대) 라, 방장 도출(`resolveSecretDirectOwner`)이
 * 호출 한 번에 후보 두 개를 해시한다. 그 도출은 목록 파생
 * (`mergeSecretConversations`)이 **행마다** 부르는 읽기 경로라, 캐시가 없으면
 * 목록이 다시 계산될 때마다 2N 회의 SHA-256 이 돈다. 앱이 도는 Hermes 는 JIT 이
 * 없어 순수 JS SHA-256 이 매우 느리다.
 *
 * 여기서 고정하는 계약:
 *   1. 같은 (방장, 상대) 를 몇 번 물어도 해시는 **1회**.
 *   2. 정규화가 같은 입력(대소문자·앞뒤 공백)은 **같은 캐시 항목**을 쓴다.
 *   3. 목록 N 행 파생의 해시 비용은 **O(N)** 이고, 같은 입력으로 다시 돌리면 **0**.
 *   4. 캐시를 비워도(상한 초과 포함) 값은 한 글자도 바뀌지 않는다 — 순수 함수다.
 */

import type { FriendSummary } from '@/api/schemas/friends';
import { sha256 } from '@/crypto/normal/primitives';
import type { NormalConversationSummary } from '@/features/chats/normal-message-db';
import {
  __resetSecretDirectRoomIdCache,
  resolveSecretDirectOwner,
  secretDirectRoomId,
  SECRET_DIRECT_OWNER,
} from '@/features/chats/secret-direct-room-id';
import type { SecretPeerConversationRecord } from '@/features/chats/secret-peer-conversations-store';
import { mergeSecretConversations } from '@/features/chats/use-local-secret-conversations';

jest.mock('@/crypto/normal/primitives', () => {
  const actual = jest.requireActual('@/crypto/normal/primitives');
  return {
    ...actual,
    sha256: jest.fn((data: Uint8Array) => actual.sha256(data)),
  };
});

const sha256Spy = sha256 as unknown as jest.Mock;

beforeEach(() => {
  __resetSecretDirectRoomIdCache();
  sha256Spy.mockClear();
});

describe('secretDirectRoomId · 메모 캐시', () => {
  test('같은 쌍을 100번 물어도 해시는 1회', () => {
    const first = secretDirectRoomId('alice', 'bob');
    for (let i = 0; i < 99; i += 1) {
      expect(secretDirectRoomId('alice', 'bob')).toBe(first);
    }
    expect(sha256Spy).toHaveBeenCalledTimes(1);
  });

  test('정규화가 같은 입력은 같은 캐시 항목을 쓴다', () => {
    const canonical = secretDirectRoomId('alice', 'bob');
    expect(secretDirectRoomId('  Alice ', 'BOB')).toBe(canonical);
    expect(secretDirectRoomId('ALICE', ' bob  ')).toBe(canonical);
    expect(sha256Spy).toHaveBeenCalledTimes(1);
  });

  test('뒤집은 쌍은 별개 항목 — 캐시가 두 방을 합치지 않는다', () => {
    const mine = secretDirectRoomId('alice', 'bob');
    const theirs = secretDirectRoomId('bob', 'alice');
    expect(mine).not.toBe(theirs);
    expect(sha256Spy).toHaveBeenCalledTimes(2);
  });

  test('캐시를 비워도 값은 그대로 — 캐시는 정답에 관여하지 않는다', () => {
    const before = secretDirectRoomId('alice', 'bob');
    __resetSecretDirectRoomIdCache();
    sha256Spy.mockClear();
    expect(secretDirectRoomId('alice', 'bob')).toBe(before);
    expect(sha256Spy).toHaveBeenCalledTimes(1);
  });

  test('항목 상한(512)을 넘겨도 값이 안 깨진다', () => {
    const golden = secretDirectRoomId('alice', 'bob');
    for (let i = 0; i < 600; i += 1) secretDirectRoomId(`u${i}`, `v${i}`);
    expect(secretDirectRoomId('alice', 'bob')).toBe(golden);
  });
});

describe('resolveSecretDirectOwner · 반복 도출', () => {
  test('같은 삼중항을 반복 도출해도 해시는 최대 2회', () => {
    const roomId = secretDirectRoomId('bob', 'alice');
    // 픽스처가 채운 캐시를 비워 도출 비용만 잰다.
    __resetSecretDirectRoomIdCache();
    sha256Spy.mockClear();
    for (let i = 0; i < 50; i += 1) {
      expect(resolveSecretDirectOwner(roomId, 'alice', 'bob')).toBe(SECRET_DIRECT_OWNER.peer);
    }
    // 후보 둘(H(self,peer) · H(peer,self))만 해시하고, 그 뒤로는 전부 캐시 히트.
    expect(sha256Spy).toHaveBeenCalledTimes(2);
  });
});

// --- 목록 파생 비용 -----------------------------------------------------------

const PEER_COUNT = 25;

function fixture(): {
  friends: FriendSummary[];
  summaries: NormalConversationSummary[];
  records: Record<string, SecretPeerConversationRecord>;
} {
  const friends: FriendSummary[] = [];
  const records: Record<string, SecretPeerConversationRecord> = {};
  for (let i = 0; i < PEER_COUNT; i += 1) {
    const peer = `bob${i}`;
    friends.push({ username: peer, nickname: `Bob ${i}` } as FriendSummary);
    // 같은 상대에 방이 둘 — 내가 방장인 방과 상대가 방장인 방.
    records[secretDirectRoomId('alice', peer)] = {
      createdBy: 'alice',
      createdAt: 1_000 + i,
      peer,
    };
    // 상대 방은 한 번 드러났던 방으로 둔다 — 첫 메시지 전의 상대 방은 목록에 안 뜬다
    // (2026-10-14). 여기서 재는 것은 행 수가 아니라 해시 비용이다.
    records[secretDirectRoomId(peer, 'alice')] = {
      createdBy: peer,
      createdAt: 2_000 + i,
      peer,
      revealedAt: 3_000 + i,
    };
  }
  return { friends, summaries: [], records };
}

describe('mergeSecretConversations · 해시 비용', () => {
  test('N 행 파생은 O(N) 해시 · 같은 입력 재파생은 0 해시', () => {
    const { friends, summaries, records } = fixture();
    const rowCount = Object.keys(records).length;
    expect(rowCount).toBe(PEER_COUNT * 2);

    // 픽스처가 채운 캐시를 비우고 시작 — 순수하게 파생 비용만 잰다.
    __resetSecretDirectRoomIdCache();
    sha256Spy.mockClear();

    const first = mergeSecretConversations(friends, summaries, records, 'alice');
    expect(first.asConversationSummaries).toHaveLength(rowCount);
    // 방장이 전부 도출돼야 한다 (배지 축). 도출 실패면 createdBy 폴백이라 이 단언이
    // 통과해도 의미가 없으므로, 값 자체를 확인한다.
    expect(first.asConversationSummaries.every((s) => s.owner_username !== null)).toBe(true);

    // 상대 한 명당 후보 두 개 = 2N. 행마다 새로 해시하면 이 수를 넘는다.
    expect(sha256Spy.mock.calls.length).toBeLessThanOrEqual(PEER_COUNT * 2);

    sha256Spy.mockClear();
    const second = mergeSecretConversations(friends, summaries, records, 'alice');
    expect(second.asConversationSummaries.map((s) => s.owner_username)).toEqual(
      first.asConversationSummaries.map((s) => s.owner_username),
    );
    // ⭐ 회귀 가드: 목록은 리렌더/재계산마다 다시 파생된다. 캐시가 사라지면 여기서
    //    다시 2N 회가 돌고, 그게 곧 메인 스레드 부하다.
    expect(sha256Spy).toHaveBeenCalledTimes(0);
  });
});
