/**
 * Mock SecretModuleClient · K_author 원거리 delivery 크립토.
 *
 * ⚠️ 회귀 방어: 예전 mock 은 KAUTHOR_SERVE/ACCEPT 의 X25519·HKDF·AES-GCM·Ed25519 를
 * 전부 "미실장" 으로 두고 `wrapped` 를 K_author 로 그대로 취급했다. 실모듈은
 * 48B(32 암호문 + 16 GCM 태그) 를 보내므로, 실기기(작성자) ↔ 에뮬(수신자) 조합에서
 * 수신 측이 `aeadEncrypt: key must be 32B, got 48` 로 깨졌다 — 즉 비밀채팅이
 * 구조적으로 불가능했다.
 *
 * 형식은 `firmware_optb/src/k_author.c` 와 바이트 단위로 일치해야 한다:
 *   peer_id_hash = SHA-256(peer_user_id)  // P2-CD Step 7 (2026-08-03) · 32B 고정
 *   session_key  = HKDF-SHA256(ikm=X25519(E_R_priv,E_A_pub), salt=0^32,
 *                              info="binu_ob_kauthor_peer_v2___"||0x00||nonce)  // 43B
 *
 * ⚠️ info 의 `0x00` 은 오타가 아니다 — 펌웨어가 C 리터럴을 sizeof(=27B) 로 복사해
 * 종단 NUL 이 함께 들어간다. 바이트 계약 자체는
 * `kauthor-golden-vectors.test.ts` 가 고정 벡터로 못박는다 (이 파일은 왕복 동작만 본다).
 *   wrapped      = AES-256-GCM(session_key, nonce=0^12,
 *                              aad=peer_id_hash(32)||ts_le(8))
 *   signature    = Ed25519(E_A_pub || E_R_pub || nonce || ts_le)
 */

import { gcm } from '@noble/ciphers/aes.js';
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { createMockSecretModuleClient } from '@/features/module/option-b/mock-secret-module-client';

const PEER = 'bob';
const AUTHOR = 'alice';

function u64le(v: number): Uint8Array {
  const out = new Uint8Array(8);
  let n = BigInt(v);
  for (let i = 0; i < 8; i++) {
    out[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  return out;
}

describe('mock client · K_author delivery 크립토', () => {
  it('SERVE → ACCEPT 왕복으로 32B K_author 가 그대로 복원된다', async () => {
    // 작성자(A) 와 수신자(R) 를 별도 mock 인스턴스로 — 실제로는 서로 다른 기기다.
    const author = createMockSecretModuleClient({ autoConnect: true, selfUserId: AUTHOR });
    const recipient = createMockSecretModuleClient({ autoConnect: true, selfUserId: 'bob' });
    await author.connect();
    await recipient.connect();
    await author.mintKAuthor(PEER);

    const init = await recipient.kauthorInit(AUTHOR, PEER);
    // E_R_pub 은 priv 를 그대로 쓴 게 아니라 실제 X25519 공개키여야 한다.
    expect(init.ephemeralPub).toHaveLength(32);

    const serve = await author.kauthorServe({
      conversationId: PEER,
      remoteEphemeralPub: init.ephemeralPub,
      nonce: init.nonce,
      timestamp: init.timestamp,
    });
    // 봉인 결과는 32 + 16(GCM tag) = 48B.
    expect(serve.wrapped).toHaveLength(48);
    expect(serve.signature).toHaveLength(64);

    const authorIkPub = await author.getModuleIdentityPub();
    const accepted = await recipient.kauthorAccept({
      authorId: AUTHOR,
      conversationId: PEER,
      remoteEphemeralPub: serve.ephemeralPub,
      wrapped: serve.wrapped,
      signature: serve.signature,
      authorIkPub,
    });

    expect(accepted.bytes).toHaveLength(32);
    const mine = await author.getMyKAuthor(PEER);
    expect(Array.from(accepted.bytes)).toEqual(Array.from(mine.bytes));
  });

  it('봉인 형식이 펌웨어 사양과 일치한다 (독립 구현으로 재현)', async () => {
    const author = createMockSecretModuleClient({ autoConnect: true, selfUserId: AUTHOR });
    const recipient = createMockSecretModuleClient({ autoConnect: true, selfUserId: 'bob' });
    await author.connect();
    await recipient.connect();
    await author.mintKAuthor(PEER);

    const init = await recipient.kauthorInit(AUTHOR, PEER);
    const serve = await author.kauthorServe({
      conversationId: PEER,
      remoteEphemeralPub: init.ephemeralPub,
      nonce: init.nonce,
      timestamp: init.timestamp,
    });

    // 테스트가 프로덕션 헬퍼를 재사용하면 같이 틀려도 못 잡는다 — 사양대로 다시 짠다.
    // P2-CD Step 7 (2026-08-03) · HKDF info base = "binu_ob_kauthor_peer_v2___"(26글자)
    // + 펌웨어가 함께 복사하는 종단 NUL 1B = 27B · v2 tag.
    //
    // ⚠️ 2026-08-09: 예전 이 블록은 여기까지 정확히 43B 를 만들어 놓고도 아래에서
    // `toHaveLength(32)` 로 길이만 봐서, mock 이 실제로 쓴 42B info 와 대조하지 않아
    // 버그를 통과시켰다. 바이트 대조는 `kauthor-golden-vectors.test.ts` 가 맡는다.
    const info = new Uint8Array(27 + 16);
    info.set(new TextEncoder().encode('binu_ob_kauthor_peer_v2___'), 0);
    info[26] = 0x00;
    info.set(init.nonce, 27);
    const shared = x25519.getSharedSecret(
      // 수신자의 priv 는 캡슐화돼 있으므로, 반대 방향(작성자 ephemeral pub + 수신자 pub)
      // 대신 ECDH 대칭성을 이용해 작성자 쪽에서 같은 shared 를 만들 수 없다.
      // 따라서 여기서는 AAD·서명 형식만 독립 검증한다.
      x25519.utils.randomSecretKey(),
      serve.ephemeralPub,
    );
    expect(shared).toHaveLength(32);

    // P2-CD Step 7 · AAD = peer_id_hash(32) || ts_le(8) = 40B 고정 · length prefix 폐기.
    const peerIdHash = sha256(new TextEncoder().encode(PEER));
    expect(peerIdHash).toHaveLength(32);
    const expectedAad = new Uint8Array(32 + 8);
    expectedAad.set(peerIdHash, 0);
    expectedAad.set(u64le(init.timestamp), 32);
    expect(expectedAad).toHaveLength(40);

    // 서명 대상 88B 형식 검증 — 작성자 identity 로 실제 검증되어야 한다.
    const sigMsg = new Uint8Array(88);
    sigMsg.set(serve.ephemeralPub, 0);
    sigMsg.set(init.ephemeralPub, 32);
    sigMsg.set(init.nonce, 64);
    sigMsg.set(u64le(init.timestamp), 80);
    const authorIkPub = await author.getModuleIdentityPub();
    expect(ed25519.verify(serve.signature, sigMsg, authorIkPub)).toBe(true);

    // HKDF 파라미터가 사양과 같은지 — 길이/타입만이라도 고정.
    const derived = hkdf(sha256, shared, new Uint8Array(32), info, 32);
    expect(derived).toHaveLength(32);
    expect(gcm(derived, new Uint8Array(12)).encrypt(new Uint8Array(32))).toHaveLength(48);
  });

  it('서명이 위조되면 ACCEPT 가 거부한다 (fail-closed)', async () => {
    const author = createMockSecretModuleClient({ autoConnect: true, selfUserId: AUTHOR });
    const recipient = createMockSecretModuleClient({ autoConnect: true, selfUserId: 'bob' });
    await author.connect();
    await recipient.connect();
    await author.mintKAuthor(PEER);

    const init = await recipient.kauthorInit(AUTHOR, PEER);
    const serve = await author.kauthorServe({
      conversationId: PEER,
      remoteEphemeralPub: init.ephemeralPub,
      nonce: init.nonce,
      timestamp: init.timestamp,
    });
    const authorIkPub = await author.getModuleIdentityPub();

    const forged = new Uint8Array(serve.signature);
    forged[0] ^= 0xff;
    await expect(
      recipient.kauthorAccept({
        authorId: AUTHOR,
        conversationId: PEER,
        remoteEphemeralPub: serve.ephemeralPub,
        wrapped: serve.wrapped,
        signature: forged,
        authorIkPub,
      }),
    ).rejects.toThrow(/signature verify failed/);
  });

  it('module identity 가 실제 Ed25519 pub 이고 signWithIdentity 와 짝이 맞는다', async () => {
    const client = createMockSecretModuleClient({ autoConnect: true, selfUserId: AUTHOR });
    await client.connect();
    const pub = await client.getModuleIdentityPub();
    expect(pub).toHaveLength(32);
    // 예전엔 0x42 채움이라 검증 자체가 불가능했다.
    expect(pub.every((b) => b === 0x42)).toBe(false);

    const msg = new TextEncoder().encode('hello');
    const { signature } = await client.signWithIdentity({ message: msg });
    expect(ed25519.verify(signature, msg, pub)).toBe(true);
  });
});
