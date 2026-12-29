/**
 * group-state-crypto · seal/unseal + sign/verify 라운드트립 · P2-B Step 2.
 */

import {
  generateGroupMasterKey,
  generateOwnerKeyPair,
  sealGroupState,
  signGroupState,
  unsealGroupState,
  verifyGroupState,
  type GroupStatePayload,
} from '@/features/chats/group-state-crypto';

function buildPayload(overrides: Partial<GroupStatePayload> = {}): GroupStatePayload {
  return {
    version: 1,
    ownerId: 'alice',
    members: ['alice', 'bob', 'carol'],
    name: '테스트 그룹',
    description: null,
    imageRef: null,
    epoch: 1,
    updatedAt: '2026-08-03T12:00:00.000Z',
    ...overrides,
  };
}

describe('sealGroupState / unsealGroupState', () => {
  it('roundtrips a payload with matching master key + pinned pub', () => {
    const masterKey = generateGroupMasterKey();
    const kp = generateOwnerKeyPair();
    const payload = buildPayload();
    const sealed = sealGroupState(payload, masterKey, kp.pub);
    expect(sealed.encryptedBlob.byteLength).toBeGreaterThan(12 + 16);
    const opened = unsealGroupState(sealed.encryptedBlob, masterKey, kp.pub);
    expect(opened).toEqual(payload);
  });

  it('rejects unseal with a different pinned pub (AAD binding)', () => {
    const masterKey = generateGroupMasterKey();
    const kp1 = generateOwnerKeyPair();
    const kp2 = generateOwnerKeyPair();
    const sealed = sealGroupState(buildPayload(), masterKey, kp1.pub);
    expect(unsealGroupState(sealed.encryptedBlob, masterKey, kp2.pub)).toBeNull();
  });

  it('rejects unseal with a different master key', () => {
    const masterKey = generateGroupMasterKey();
    const otherKey = generateGroupMasterKey();
    const kp = generateOwnerKeyPair();
    const sealed = sealGroupState(buildPayload(), masterKey, kp.pub);
    expect(unsealGroupState(sealed.encryptedBlob, otherKey, kp.pub)).toBeNull();
  });

  it('rejects tampered ciphertext', () => {
    const masterKey = generateGroupMasterKey();
    const kp = generateOwnerKeyPair();
    const sealed = sealGroupState(buildPayload(), masterKey, kp.pub);
    // Flip last tag byte.
    sealed.encryptedBlob[sealed.encryptedBlob.length - 1] ^= 0xff;
    expect(unsealGroupState(sealed.encryptedBlob, masterKey, kp.pub)).toBeNull();
  });

  it('produces different blobs on each seal (fresh nonce)', () => {
    const masterKey = generateGroupMasterKey();
    const kp = generateOwnerKeyPair();
    const payload = buildPayload();
    const a = sealGroupState(payload, masterKey, kp.pub);
    const b = sealGroupState(payload, masterKey, kp.pub);
    expect(a.encryptedBlob).not.toEqual(b.encryptedBlob);
    // Both open to the same payload though.
    expect(unsealGroupState(a.encryptedBlob, masterKey, kp.pub)).toEqual(payload);
    expect(unsealGroupState(b.encryptedBlob, masterKey, kp.pub)).toEqual(payload);
  });

  it('sorts members deterministically in the sealed payload', () => {
    const masterKey = generateGroupMasterKey();
    const kp = generateOwnerKeyPair();
    const p = buildPayload({ members: ['zoe', 'alice', 'bob'] });
    const sealed = sealGroupState(p, masterKey, kp.pub);
    const opened = unsealGroupState(sealed.encryptedBlob, masterKey, kp.pub);
    expect(opened?.members).toEqual(['alice', 'bob', 'zoe']);
  });

  it('validates payload shape on seal', () => {
    const masterKey = generateGroupMasterKey();
    const kp = generateOwnerKeyPair();
    expect(() =>
      sealGroupState({ ...buildPayload(), version: 2 as never }, masterKey, kp.pub),
    ).toThrow(/version/);
    expect(() => sealGroupState({ ...buildPayload(), members: [''] }, masterKey, kp.pub)).toThrow(
      /members/,
    );
    expect(() => sealGroupState({ ...buildPayload(), epoch: -1 }, masterKey, kp.pub)).toThrow(
      /epoch/,
    );
  });
});

describe('signGroupState / verifyGroupState', () => {
  it('roundtrips a signature over encrypted blob', () => {
    const masterKey = generateGroupMasterKey();
    const kp = generateOwnerKeyPair();
    const sealed = sealGroupState(buildPayload(), masterKey, kp.pub);
    const sig = signGroupState(sealed.encryptedBlob, kp.priv);
    expect(sig.length).toBe(64);
    expect(verifyGroupState(sealed.encryptedBlob, sig, kp.pub)).toBe(true);
  });

  it('fails verify with wrong pub', () => {
    const masterKey = generateGroupMasterKey();
    const kp1 = generateOwnerKeyPair();
    const kp2 = generateOwnerKeyPair();
    const sealed = sealGroupState(buildPayload(), masterKey, kp1.pub);
    const sig = signGroupState(sealed.encryptedBlob, kp1.priv);
    expect(verifyGroupState(sealed.encryptedBlob, sig, kp2.pub)).toBe(false);
  });

  it('fails verify with tampered blob', () => {
    const masterKey = generateGroupMasterKey();
    const kp = generateOwnerKeyPair();
    const sealed = sealGroupState(buildPayload(), masterKey, kp.pub);
    const sig = signGroupState(sealed.encryptedBlob, kp.priv);
    const tampered = new Uint8Array(sealed.encryptedBlob);
    tampered[0] ^= 0x01;
    expect(verifyGroupState(tampered, sig, kp.pub)).toBe(false);
  });

  it('rejects malformed lengths', () => {
    const kp = generateOwnerKeyPair();
    expect(verifyGroupState(new Uint8Array(4), new Uint8Array(10), kp.pub)).toBe(false);
    expect(verifyGroupState(new Uint8Array(4), new Uint8Array(64), new Uint8Array(4))).toBe(false);
  });
});
