/**
 * group-identity · Group ID 파생 · 시그널 Groups V2 정합 · unit tests.
 *
 * 시그널 · GroupMasterKey → HKDF-SHA256 → GroupIdentifier · 파생 검증.
 * BINU · noble · 자체 구현 · deterministic · 성질 · 확인.
 */

import {
  deriveGroupId,
  generateGroupIdentity,
  GROUP_IDENTIFIER_LEN,
  GROUP_MASTER_KEY_LEN,
} from '@/crypto/group/group-identity';

describe('group-identity · generateGroupIdentity', () => {
  it('1. masterKey · 32B · groupId · 66자 (g_ + 64 hex)', () => {
    const id = generateGroupIdentity('g');
    expect(id.masterKey.length).toBe(GROUP_MASTER_KEY_LEN);
    expect(id.masterKey.length).toBe(32);
    expect(id.groupId).toMatch(/^g_[0-9a-f]{64}$/);
    expect(id.groupId.length).toBe(66);
  });

  it('2. sg_ prefix · 비밀 그룹 · 67자', () => {
    const id = generateGroupIdentity('sg');
    expect(id.groupId).toMatch(/^sg_[0-9a-f]{64}$/);
    expect(id.groupId.length).toBe(67);
  });

  it('3. 매 호출 · 새 masterKey · 새 groupId · 랜덤성', () => {
    const a = generateGroupIdentity('g');
    const b = generateGroupIdentity('g');
    expect(a.masterKey).not.toEqual(b.masterKey);
    expect(a.groupId).not.toBe(b.groupId);
  });
});

describe('group-identity · deriveGroupId · deterministic', () => {
  it('4. 같은 · masterKey · 항상 · 같은 · groupId 파생', () => {
    const masterKey = new Uint8Array(32).fill(0x42);
    const id1 = deriveGroupId(masterKey, 'g');
    const id2 = deriveGroupId(masterKey, 'g');
    expect(id1).toBe(id2);
  });

  it('5. 다른 · prefix · 다른 · groupId (같은 masterKey)', () => {
    const masterKey = new Uint8Array(32).fill(0x99);
    const idG = deriveGroupId(masterKey, 'g');
    const idSg = deriveGroupId(masterKey, 'sg');
    // prefix 만 다르고 · hex 부분 · 같음
    expect(idG.slice(2)).toBe(idSg.slice(3));
  });

  it('6. 이웃 · masterKey · 완전 다른 · groupId (avalanche 효과)', () => {
    const k1 = new Uint8Array(32).fill(0x00);
    const k2 = new Uint8Array(32).fill(0x00);
    k2[0] = 0x01; // 1 bit 만 다름
    const id1 = deriveGroupId(k1, 'g');
    const id2 = deriveGroupId(k2, 'g');
    expect(id1).not.toBe(id2);
    // hex 부분 · 대부분 · 달라야 (HKDF · avalanche)
    const hex1 = id1.slice(2);
    const hex2 = id2.slice(2);
    let sameCount = 0;
    for (let i = 0; i < hex1.length; i++) {
      if (hex1[i] === hex2[i]) sameCount++;
    }
    // 우연히 · 같을 확률 · 문자당 · 1/16 · 64자 중 · 6개 이하 · 기대
    expect(sameCount).toBeLessThan(20);
  });

  it('7. 잘못된 · masterKey 길이 · throw', () => {
    expect(() => deriveGroupId(new Uint8Array(16), 'g')).toThrow(/32B/);
    expect(() => deriveGroupId(new Uint8Array(64), 'g')).toThrow(/32B/);
  });
});

describe('group-identity · 시그널 정합 · 상수', () => {
  it('8. GROUP_MASTER_KEY_LEN · 시그널 · 32B (AES-256 등가)', () => {
    expect(GROUP_MASTER_KEY_LEN).toBe(32);
  });

  it('9. GROUP_IDENTIFIER_LEN · 시그널 · 32B (256-bit)', () => {
    expect(GROUP_IDENTIFIER_LEN).toBe(32);
  });
});
