import { p256 } from '@noble/curves/nist.js';

import { toBase64 } from '@/crypto/encoding';
import { devicePublicKeyToPoint, spkiFromUncompressedPoint } from '@/crypto/public-key-crypto';
import { generateRoomKey, isValidWrapBlob, unwrapRoomKey } from '@/crypto/secret-room-key-crypto';
import { buildSecretRoomWraps } from '@/features/chats/secret-room-model';
import { conversationRoute } from '@/features/chats/new-conversation';

function keypair() {
  const privateKey = p256.utils.randomSecretKey();
  return { privateKey, publicKey: p256.getPublicKey(privateKey, false) };
}

describe('buildSecretRoomWraps', () => {
  it('wraps the room key to self + peer; each wrap is valid and unwraps back to K', () => {
    const self = keypair();
    const peer = keypair();
    const roomKey = generateRoomKey();

    const wraps = buildSecretRoomWraps(roomKey, self.publicKey, peer.publicKey);

    expect(isValidWrapBlob(wraps.wrapped_room_key_for_sender)).toBe(true);
    expect(isValidWrapBlob(wraps.wrapped_room_key_for_recipient)).toBe(true);
    expect(unwrapRoomKey(wraps.wrapped_room_key_for_sender, self.privateKey)).toEqual(roomKey);
    expect(unwrapRoomKey(wraps.wrapped_room_key_for_recipient!, peer.privateKey)).toEqual(roomKey);
    // Distinct ECIES blobs (different recipients / ephemeral keys).
    expect(wraps.wrapped_room_key_for_sender).not.toBe(wraps.wrapped_room_key_for_recipient);
  });

  it('wraps to a peer device key decoded from its Base64 SPKI (the real recipient path)', () => {
    const peer = keypair();
    const roomKey = generateRoomKey();
    // The server returns device_enc_public_key as Base64 SPKI DER.
    const peerDeviceKeyBase64 = toBase64(spkiFromUncompressedPoint(peer.publicKey));

    const peerPoint = devicePublicKeyToPoint(peerDeviceKeyBase64);
    expect(peerPoint).toEqual(peer.publicKey);

    const wraps = buildSecretRoomWraps(roomKey, keypair().publicKey, peerPoint);
    expect(unwrapRoomKey(wraps.wrapped_room_key_for_recipient!, peer.privateKey)).toEqual(roomKey);
  });

  it('self-only fallback: no peer key → only the sender wrap', () => {
    const self = keypair();
    const roomKey = generateRoomKey();

    const wraps = buildSecretRoomWraps(roomKey, self.publicKey);

    expect(isValidWrapBlob(wraps.wrapped_room_key_for_sender)).toBe(true);
    expect(wraps.wrapped_room_key_for_recipient).toBeUndefined();
    expect(unwrapRoomKey(wraps.wrapped_room_key_for_sender, self.privateKey)).toEqual(roomKey);
  });
});

describe('conversationRoute (라우트 param 은 생성된 conversation id 를 쓴다)', () => {
  // Option B 이관: 비밀방은 `/gate` 대신 `/chat?secret=1` 로 진입하고 관문은
  // SecretModuleGate(모듈 phase + 방별 PIN) 가 맡는다. 옛 `created=1` 은 레거시
  // 게이트 전용 신호라 사라졌다. 이 describe 의 핵심 계약은 여전히
  // "id 슬롯에 friendId 가 아니라 생성된 conversation_id 가 들어간다" 이다.
  it('secret → /chat/{conversationId} · secret=1 + peer (id 슬롯에 friendId 가 아님)', () => {
    expect(conversationRoute('secret', 'r_created123', 'bob')).toEqual({
      pathname: '/chat/[conversationId]',
      params: { conversationId: 'r_created123', peer: 'bob', secret: '1' },
    });
  });

  it('peer 가 없어도 secret=1 은 반드시 붙는다 (없으면 평문 스레드가 마운트됨)', () => {
    expect(conversationRoute('secret', 'r_created123')).toEqual({
      pathname: '/chat/[conversationId]',
      params: { conversationId: 'r_created123', secret: '1' },
    });
  });

  it('normal → /chat/{conversationId}', () => {
    expect(conversationRoute('normal', 'r_created123')).toEqual({
      pathname: '/chat/[conversationId]',
      params: { conversationId: 'r_created123' },
    });
  });
});
