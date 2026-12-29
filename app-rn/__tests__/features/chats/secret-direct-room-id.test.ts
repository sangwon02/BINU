/**
 * 비밀 1:1 · 방장별 방 id · 순수 파생 테스트.
 *
 * 커버리지:
 *   1. 결정성 · 같은 (방장, 상대) → 항상 같은 id
 *   2. 순서가 의미를 갖는다 · (a,b) ≠ (b,a)
 *   3. 형식 · `sd_` + hex64 · 67자 · 서버 ROOM_ID_MAX_LENGTH(80) 이내
 *   4. 골든 벡터 · 형식이 조용히 바뀌면 즉시 깨진다
 *   5. 방장 도출 3케이스 · self / peer / null
 *   6. 접두 판정 · 그룹 id(`g_`/`sg_`)·username 과 안 겹친다
 *   7. 대소문자·공백 정규화 정책 (sameUsername 과 같은 규율)
 */

import { isGroupConversationId, isSecretGroupId } from '@/crypto/group/group-identity';
import { isGroupRoomId, isSecretGroupRoomId } from '@/features/chats/group-model';
import {
  SECRET_DIRECT_OWNER,
  SECRET_DIRECT_ROOM_ID_LENGTH,
  SECRET_DIRECT_ROOM_ID_PREFIX,
  isSecretDirectRoomId,
  resolveSecretDirectOwner,
  secretDirectRoomId,
} from '@/features/chats/secret-direct-room-id';
import { sameUsername } from '@/features/chats/secret-destructive-model';

/** 서버 `binu_server/db/session.py::ROOM_ID_MAX_LENGTH`. */
const SERVER_ROOM_ID_MAX_LENGTH = 80;

describe('secretDirectRoomId · 파생', () => {
  test('결정성 · 같은 쌍은 항상 같은 id', () => {
    const a = secretDirectRoomId('alice', 'bob');
    const b = secretDirectRoomId('alice', 'bob');
    expect(a).toBe(b);
  });

  test('순서가 의미를 갖는다 · (방장, 상대) 뒤집으면 다른 방', () => {
    expect(secretDirectRoomId('alice', 'bob')).not.toBe(secretDirectRoomId('bob', 'alice'));
  });

  test('형식 · sd_ + hex64 · 67자 · 서버 최대 길이 이내', () => {
    const id = secretDirectRoomId('alice', 'bob');
    expect(id).toMatch(/^sd_[0-9a-f]{64}$/);
    expect(id).toHaveLength(SECRET_DIRECT_ROOM_ID_LENGTH);
    expect(SECRET_DIRECT_ROOM_ID_LENGTH).toBe(67);
    expect(id.length).toBeLessThanOrEqual(SERVER_ROOM_ID_MAX_LENGTH);
    expect(id.startsWith(SECRET_DIRECT_ROOM_ID_PREFIX)).toBe(true);
  });

  test('골든 벡터 · sha256("binu/secret-direct/v1|owner|peer")', () => {
    // 구현을 참조하지 않고 도메인 문자열 규약에서 직접 뽑은 값 — 형식(도메인
    // 문자열 · 구분자 · 접두)이 바뀌면 여기서 즉시 깨진다.
    expect(secretDirectRoomId('alice', 'bob')).toBe(
      'sd_85adfb117a16b641077fc1308f2e4c87260adf805a8d5ca808eb5db03afb06de',
    );
    expect(secretDirectRoomId('bob', 'alice')).toBe(
      'sd_1090926830cfa5c1ab3110cc3c8676d0050578ad85dae102fea072d480433bc0',
    );
  });

  test('빈 입력 · throw (빈 id 로 서로 다른 사람이 한 방에 수렴하면 안 된다)', () => {
    expect(() => secretDirectRoomId('', 'bob')).toThrow();
    expect(() => secretDirectRoomId('alice', '')).toThrow();
    expect(() => secretDirectRoomId('   ', 'bob')).toThrow();
  });

  test('긴 username 도 id 길이는 고정 67자 (해시라서)', () => {
    const long = 'x'.repeat(300);
    expect(secretDirectRoomId(long, 'bob')).toHaveLength(SECRET_DIRECT_ROOM_ID_LENGTH);
  });
});

describe('secretDirectRoomId · 대소문자/공백 정규화', () => {
  test('대소문자 무시 · sameUsername 과 같은 규율', () => {
    // sameUsername 이 같은 사람으로 보는 표기는 같은 방이어야 한다 — 안 그러면
    // 권한 판정 축(대소문자 무시)과 방 축(대소문자 구분)이 어긋난다.
    expect(sameUsername('Alice', 'alice')).toBe(true);
    expect(secretDirectRoomId('Alice', 'BOB')).toBe(secretDirectRoomId('alice', 'bob'));
  });

  test('앞뒤 공백 제거 · 오타성 공백이 방을 영구히 가르지 않게', () => {
    expect(secretDirectRoomId('  alice  ', '\tbob\n')).toBe(secretDirectRoomId('alice', 'bob'));
  });

  test('다른 사람은 여전히 다른 방', () => {
    expect(secretDirectRoomId('alice', 'bob')).not.toBe(secretDirectRoomId('alice', 'carol'));
  });
});

describe('isSecretDirectRoomId', () => {
  test('자기 자신이 만든 id 는 참', () => {
    expect(isSecretDirectRoomId(secretDirectRoomId('alice', 'bob'))).toBe(true);
  });

  test('그룹 id · username · 빈 값 · 잘못된 형식은 거짓', () => {
    expect(isSecretDirectRoomId(`g_${'a'.repeat(64)}`)).toBe(false);
    expect(isSecretDirectRoomId(`sg_${'a'.repeat(64)}`)).toBe(false);
    expect(isSecretDirectRoomId('bob')).toBe(false);
    expect(isSecretDirectRoomId('')).toBe(false);
    expect(isSecretDirectRoomId(null)).toBe(false);
    expect(isSecretDirectRoomId(undefined)).toBe(false);
    expect(isSecretDirectRoomId('sd_')).toBe(false);
    expect(isSecretDirectRoomId(`sd_${'a'.repeat(63)}`)).toBe(false);
    expect(isSecretDirectRoomId(`sd_${'a'.repeat(65)}`)).toBe(false);
    // 대문자 hex 는 정본이 아니다 (파생은 항상 소문자)
    expect(isSecretDirectRoomId(`sd_${'A'.repeat(64)}`)).toBe(false);
  });
});

describe('sd_ 접두 · 기존 그룹 축 판정과 충돌하지 않는다', () => {
  test('앱 · 그룹 판정 4종이 모두 거짓', () => {
    const id = secretDirectRoomId('alice', 'bob');
    expect(isGroupConversationId(id)).toBe(false);
    expect(isSecretGroupId(id)).toBe(false);
    expect(isGroupRoomId(id)).toBe(false);
    expect(isSecretGroupRoomId(id)).toBe(false);
    expect(id.startsWith('g_')).toBe(false);
    expect(id.startsWith('sg_')).toBe(false);
  });

  test('서버 group id regex 에 안 걸린다', () => {
    // server/binu_server/schemas/{conversations,group,normal_e2ee}.py 의 패턴.
    const serverGroupIdPattern = /^(?:g|sg)_[0-9a-f]{64}$/;
    expect(serverGroupIdPattern.test(secretDirectRoomId('alice', 'bob'))).toBe(false);
  });
});

describe('resolveSecretDirectOwner · 방 id 만으로 방장 도출', () => {
  test('내가 방장 → self', () => {
    const roomId = secretDirectRoomId('alice', 'bob');
    expect(resolveSecretDirectOwner(roomId, 'alice', 'bob')).toBe(SECRET_DIRECT_OWNER.self);
  });

  test('상대가 방장 → peer', () => {
    const roomId = secretDirectRoomId('bob', 'alice');
    expect(resolveSecretDirectOwner(roomId, 'alice', 'bob')).toBe(SECRET_DIRECT_OWNER.peer);
  });

  test('어느 후보와도 안 맞으면 null (모르면 침묵)', () => {
    const otherRoom = secretDirectRoomId('carol', 'dave');
    expect(resolveSecretDirectOwner(otherRoom, 'alice', 'bob')).toBeNull();
  });

  test('형식이 아니거나 self/peer 를 모르면 null', () => {
    const roomId = secretDirectRoomId('alice', 'bob');
    expect(resolveSecretDirectOwner('bob', 'alice', 'bob')).toBeNull();
    expect(resolveSecretDirectOwner(`sg_${'a'.repeat(64)}`, 'alice', 'bob')).toBeNull();
    expect(resolveSecretDirectOwner(null, 'alice', 'bob')).toBeNull();
    expect(resolveSecretDirectOwner(undefined, 'alice', 'bob')).toBeNull();
    expect(resolveSecretDirectOwner(roomId, null, 'bob')).toBeNull();
    expect(resolveSecretDirectOwner(roomId, 'alice', undefined)).toBeNull();
    expect(resolveSecretDirectOwner(roomId, '', 'bob')).toBeNull();
  });

  test('대소문자가 달라도 같은 사람으로 도출된다', () => {
    const roomId = secretDirectRoomId('alice', 'bob');
    expect(resolveSecretDirectOwner(roomId, 'ALICE', 'Bob')).toBe(SECRET_DIRECT_OWNER.self);
  });

  test('나에게 보내는 방(self === peer) 은 self', () => {
    const roomId = secretDirectRoomId('alice', 'alice');
    expect(resolveSecretDirectOwner(roomId, 'alice', 'alice')).toBe(SECRET_DIRECT_OWNER.self);
  });

  test('두 후보가 서로 배타 · 같은 상대라도 방장이 다르면 다른 답', () => {
    const mine = secretDirectRoomId('alice', 'bob');
    const theirs = secretDirectRoomId('bob', 'alice');
    expect(mine).not.toBe(theirs);
    expect(resolveSecretDirectOwner(mine, 'alice', 'bob')).toBe(SECRET_DIRECT_OWNER.self);
    expect(resolveSecretDirectOwner(theirs, 'alice', 'bob')).toBe(SECRET_DIRECT_OWNER.peer);
    // 상대 쪽 기기에서 보면 정확히 뒤집힌다 (별도 동기화 없이 양쪽이 일치)
    expect(resolveSecretDirectOwner(mine, 'bob', 'alice')).toBe(SECRET_DIRECT_OWNER.peer);
    expect(resolveSecretDirectOwner(theirs, 'bob', 'alice')).toBe(SECRET_DIRECT_OWNER.self);
  });
});
