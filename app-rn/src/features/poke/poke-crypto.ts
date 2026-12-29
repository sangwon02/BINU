import { x25519 } from '@noble/curves/ed25519.js';
import { utf8ToBytes } from '@noble/ciphers/utils.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { fromBase64, toBase64 } from '@/crypto/encoding';
import { decrypt, encrypt, type EncryptedBody } from '@/crypto/message-crypto';

/**
 * 콕 채팅 봉인 (2026-11-11).
 *
 * 콕 채팅은 1회성이라 Signal 세션(1:1 일반채팅)과 섞지 않는다. 찌를 때 · 반응할 때 각자
 * **일회용 X25519 키**를 만들어 공개키만 서버에 싣고, 두 공개키가 모이면
 *
 *   key = HKDF-SHA256(IKM = X25519(내 비밀키, 상대 공개키),
 *                     salt = SHA-256(찌른 쪽 공개키 ‖ 반응한 쪽 공개키),
 *                     info = "binu_poke_room_v1", L = 32)
 *
 * 로 방 열쇠를 만든다. 글은 기존 AES-256-GCM(`message-crypto`)으로 봉인한다. 방에서 나가면
 * 키를 버리므로 지난 글은 이 기기에서도 다시 열 수 없다.
 *
 * 한계: 공개키를 서버가 전해 주므로 서버가 키를 바꿔치기하는 능동 공격은 막지 못한다(신원 키
 * 서명이 없다). 서버가 평문을 보거나 저장하지 않는다는 정책은 지킨다.
 */

const INFO = utf8ToBytes('binu_poke_room_v1');

export interface PokeKeyPair {
  /** base64(32B) */
  privateKey: string;
  /** base64(32B) — 서버 `public_key` (44자). */
  publicKey: string;
}

export function generatePokeKeyPair(): PokeKeyPair {
  const { secretKey, publicKey } = x25519.keygen();
  return { privateKey: toBase64(secretKey), publicKey: toBase64(publicKey) };
}

/** 방 열쇠 — 두 사람이 같은 값을 얻도록 salt 는 (찌른 쪽, 반응한 쪽) 순서로 고정한다. */
export function derivePokeRoomKey(input: {
  myPrivateKey: string;
  peerPublicKey: string;
  pokerPublicKey: string;
  reactorPublicKey: string;
}): Uint8Array {
  const shared = x25519.getSharedSecret(
    fromBase64(input.myPrivateKey),
    fromBase64(input.peerPublicKey),
  );
  const poker = fromBase64(input.pokerPublicKey);
  const reactor = fromBase64(input.reactorPublicKey);
  const joined = new Uint8Array(poker.length + reactor.length);
  joined.set(poker, 0);
  joined.set(reactor, poker.length);
  return hkdf(sha256, shared, sha256(joined), INFO, 32);
}

export function sealPokeText(text: string, roomKey: Uint8Array): EncryptedBody {
  return encrypt(text, roomKey);
}

/** 못 열면 null — 키를 잃었거나(앱 재설치) 깨진 글이다. */
export function openPokeText(
  ciphertext: string,
  nonce: string,
  roomKey: Uint8Array,
): string | null {
  return decrypt(ciphertext, nonce, roomKey);
}
