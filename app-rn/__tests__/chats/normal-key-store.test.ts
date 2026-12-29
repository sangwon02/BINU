import { p256 } from '@noble/curves/nist.js';

import { generateRoomKey, unwrapRoomKey, wrapRoomKey } from '@/crypto/secret-room-key-crypto';
import { deriveSharedRoomWraps } from '@/features/chats/normal-key-manager';
import { useNormalKeyStore } from '@/features/chats/normal-key-store';

/**
 * Phase 1 유닛 — 일반채팅 E2E 키 기반.
 *   • 키 스토어: 대화당 단일 키 put/get/wipe + 제로화 규율(CLAUDE.md §5).
 *   • 방키 배포 라운드트립: 디바이스 P-256 키로 wrap→unwrap 이 원문을 복원(매니저
 *     `unwrapToRoomKey` 가 의존하는 정확한 흐름). SecureStore 는 native 라 매니저
 *     자체 대신 순수 crypto 로 검증한다.
 */

const ROOM = 'r_room_1';

function resetStore(): void {
  useNormalKeyStore.getState().wipeAllRoomKeys();
}

describe('useNormalKeyStore', () => {
  afterEach(resetStore);

  it('put/get a single shared key per conversation', () => {
    const key = new Uint8Array(32).fill(7);
    useNormalKeyStore.getState().putRoomKey(ROOM, key);
    expect(useNormalKeyStore.getState().getRoomKey(ROOM)).toBe(key);
    expect(useNormalKeyStore.getState().getRoomKey('r_other')).toBeNull();
  });

  it('putRoomKey zeroizes the replaced slot before dropping it', () => {
    const first = new Uint8Array(32).fill(9);
    useNormalKeyStore.getState().putRoomKey(ROOM, first);
    useNormalKeyStore.getState().putRoomKey(ROOM, new Uint8Array(32).fill(1));
    // 교체된 옛 키는 제로화되어야 한다 — RAM 에 평문 키가 남지 않게.
    expect(Array.from(first).every((b) => b === 0)).toBe(true);
  });

  it('wipeRoomKey zeroizes and removes only that room', () => {
    const key = new Uint8Array(32).fill(5);
    useNormalKeyStore.getState().putRoomKey(ROOM, key);
    useNormalKeyStore.getState().putRoomKey('r_keep', new Uint8Array(32).fill(2));
    useNormalKeyStore.getState().wipeRoomKey(ROOM);
    expect(Array.from(key).every((b) => b === 0)).toBe(true);
    expect(useNormalKeyStore.getState().getRoomKey(ROOM)).toBeNull();
    expect(useNormalKeyStore.getState().getRoomKey('r_keep')).not.toBeNull();
  });

  it('wipeRoomKey on an absent room is a no-op', () => {
    expect(() => useNormalKeyStore.getState().wipeRoomKey('nope')).not.toThrow();
  });

  it('wipeAllRoomKeys zeroizes every key — logout regime', () => {
    const a = new Uint8Array(32).fill(3);
    const b = new Uint8Array(32).fill(4);
    useNormalKeyStore.getState().putRoomKey('r_a', a);
    useNormalKeyStore.getState().putRoomKey('r_b', b);
    useNormalKeyStore.getState().wipeAllRoomKeys();
    expect(Array.from(a).every((x) => x === 0)).toBe(true);
    expect(Array.from(b).every((x) => x === 0)).toBe(true);
    expect(useNormalKeyStore.getState().getRoomKey('r_a')).toBeNull();
  });
});

describe('room-key ECIES round-trip (device chat key)', () => {
  it('wrap to a device public key then unwrap with its private key recovers the room key', () => {
    // 매니저의 디바이스 키 = per-install P-256. 방키를 그 공개점으로 wrap 하고
    // 개인키로 unwrap 하면 원문 32B 가 복원돼야 한다(unwrapToRoomKey 의 코어).
    const devicePriv = p256.utils.randomSecretKey();
    const devicePub = p256.getPublicKey(devicePriv, false); // 65B uncompressed
    const roomKey = generateRoomKey();

    const wrapped = wrapRoomKey(roomKey, devicePub);
    const recovered = unwrapRoomKey(wrapped, devicePriv);

    expect(Array.from(recovered)).toEqual(Array.from(roomKey));
  });

  it('unwrap with the wrong private key throws (fail-closed)', () => {
    const devicePub = p256.getPublicKey(p256.utils.randomSecretKey(), false);
    const wrapped = wrapRoomKey(generateRoomKey(), devicePub);
    const attacker = p256.utils.randomSecretKey();
    expect(() => unwrapRoomKey(wrapped, attacker)).toThrow();
  });
});

describe('deriveSharedRoomWraps (single shared 1:1 key, D1)', () => {
  it('both participants unwrap the same room key', () => {
    const mePriv = p256.utils.randomSecretKey();
    const mePub = p256.getPublicKey(mePriv, false);
    const peerPriv = p256.utils.randomSecretKey();
    const peerPub = p256.getPublicKey(peerPriv, false);
    const roomKey = generateRoomKey();

    const { wrappedForSender, wrappedForRecipient } = deriveSharedRoomWraps(
      roomKey,
      mePub,
      peerPub,
    );
    // 단일 공유 키: 두 참가자가 각자 개인키로 unwrap 하면 같은 K 가 나온다.
    expect(Array.from(unwrapRoomKey(wrappedForSender, mePriv))).toEqual(Array.from(roomKey));
    expect(Array.from(unwrapRoomKey(wrappedForRecipient, peerPriv))).toEqual(Array.from(roomKey));
    // 서로 다른 공개키로 wrap 했으니 blob 자체는 달라야 한다.
    expect(wrappedForSender).not.toEqual(wrappedForRecipient);
  });

  it('falls back to self-only when the peer key is absent', () => {
    const mePriv = p256.utils.randomSecretKey();
    const mePub = p256.getPublicKey(mePriv, false);
    const roomKey = generateRoomKey();

    const wraps = deriveSharedRoomWraps(roomKey, mePub);
    expect(wraps.wrappedForRecipient).toBe(wraps.wrappedForSender);
    expect(Array.from(unwrapRoomKey(wraps.wrappedForSender, mePriv))).toEqual(Array.from(roomKey));
  });
});
